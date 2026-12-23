import { Injectable, Optional, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, count, desc, eq, gte, inArray, isNull, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CommsService } from '../../comms/comms.service.js';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { checkoutOrders } from '../../database/schema/commerce.js';
import { eventRecords, gateMovements } from '../../database/schema/events-v2.js';
import { checkIns, events, tickets, ticketSales, ticketTypes } from '../../database/schema/events.js';
import { companyProfile } from '../../database/schema/index.js';
import { paymentIntents } from '../../database/schema/payments.js';
import { kigaliDate } from '../../domain/dates.js';
import { normalizeRwPhone } from '../../ecommerce/ecommerce.rules.js';
import { linkParty } from '../../parties/link.js';
import { AccountContext, partyScope } from '../../parties/account/account.context.js';
import { PaymentsService } from '../../payments/payments.service.js';
import { PaymentPurposeRegistry, type Booking, type Intent } from '../../payments/purpose.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { NumberingService } from '../../shared/numbering/numbering.service.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { BoxOfficeService } from '../box-office.service.js';
import { CheckInService } from '../checkin.service.js';
import { assertEvents, assertOpen } from '../context.js';
import { clean, EventsRepository, type EventRow } from '../events.repository.js';
import { parseScan, qrToken, ticketCode } from '../events.rules.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { KINDS, type gateBody, type ticketActionBody, type answerBody, type notifyBody } from './kinds.js';
import { OpsService, type Rec } from './ops.service.js';
import { assertUnseated, availableOf, policyOf, priceNow, typeMeta } from './policy.js';
import { googlePass, pkpass, type PassInfo } from './wallet.js';

type Ticket = typeof tickets.$inferSelect;
type Sale = typeof ticketSales.$inferSelect;
type Owned = { ticket: Ticket; sale: Sale; ev: EventRow };
type Change = z.output<typeof ticketActionBody>;
type Action = 'transfer' | 'name-change' | 'upgrade' | 'exchange' | 'refund';
type Type = typeof ticketTypes.$inferSelect;

/** Money and provider rules were checked when the intent was made; the buyer is acting on their own ticket. */
const systemUser = (id: string) => ({ userId: id, companyId: CompanyContext.require().companyId, role: 'ceo', departmentId: null, permissions: {}, approvalLimit: null, accessEndsAt: null, mfa: true }) as unknown as SessionUser;
const who = () => {
  const { companyId, userId } = CompanyContext.require();
  return { companyId, createdBy: userId };
};

/** A ticket's life after the sale, the gate, and what outside people see of both. */
@Injectable()
export class TicketsService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly repo: EventsRepository,
    private readonly box: BoxOfficeService,
    private readonly door: CheckInService,
    private readonly ops: OpsService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly numbering: NumberingService,
    private readonly comms: CommsService,
    private readonly config: ConfigService<Env, true>,
    private readonly purposes: PaymentPurposeRegistry,
    @Optional() private readonly payments?: PaymentsService,
  ) {}

  onModuleInit() {
    this.box.refundViaProvider = (tx, sale, reason) => this.sendMoneyBack(tx, sale, reason);
    this.purposes.register({
      purposes: ['ticket-upgrade'],
      authorize: (user) => assertEvents(user, 'edit'),
      describe: async (tx, subject) => {
        const rec = await this.ops.get(tx, subject.id!);
        if (rec.status !== 'awaiting-payment') throw new AppError('conflict', `This change is ${rec.status}.`);
        return { amount: rec.amount, direction: 'in', partyId: rec.partyId, label: rec.title };
      },
      apply: (tx, intent, _actor, b) => this.upgradePaid(tx, intent, b),
    });
  }

  private site(path: string) {
    return `${this.config.get('SITE_ORIGIN', { infer: true })}${path}`;
  }

  private log(ticket: Ticket, summaryText: string, reason?: string) {
    return this.audit.record({ action: 'update', entity: 'ticket', entityId: ticket.id, entityRef: ticket.code, summary: summaryText, reason, module: 'events' });
  }

  /** Locks the event first, like every sales command, then the ticket and its sale. */
  private async lock(tx: Tx, where: { id: string } | { code: string }): Promise<Owned> {
    const match = 'id' in where ? eq(tickets.id, where.id) : eq(tickets.code, where.code.trim().toUpperCase());
    const [found] = await tx.select({ eventId: tickets.eventId }).from(tickets).where(match);
    if (!found) throw new AppError('not-found', 'Ticket not found.');
    const ev = await this.repo.event(tx, { id: found.eventId }, true);
    const [ticket] = await tx.select().from(tickets).where(match).for('update');
    const [sale] = await tx.select().from(ticketSales).where(eq(ticketSales.id, ticket!.saleId)).for('update');
    return { ticket: ticket!, sale: sale!, ev };
  }

  private assertUsable({ ticket, sale, ev }: Owned) {
    assertOpen(ev);
    if (ticket.status !== 'valid' || sale.status !== 'paid') throw new AppError('conflict', `This ticket is ${ticket.status === 'valid' ? sale.status : ticket.status}.`);
    if (ev.status === 'cancelled') throw new AppError('conflict', 'This event is cancelled.');
    if (ev.endsAt <= this.clock.now()) throw new AppError('conflict', 'This event is over.');
  }

  private newOwnerCode(tx: Tx, o: Owned, values: Partial<Ticket>) {
    // A new code kills the old QR, so a screenshot sent before the change is worthless.
    return tx.update(tickets).set({ ...values, code: ticketCode(o.ev.name), version: o.ticket.version + 1 }).where(eq(tickets.id, o.ticket.id)).returning().then((r) => r[0]!);
  }

  async transfer(tx: Tx, o: Owned, input: Change) {
    this.assertUsable(o);
    if (!(await policyOf(tx, o.ev.id)).transfers) throw new AppError('conflict', 'Tickets for this event cannot be transferred.');
    const phone = input.phone && normalizeRwPhone(input.phone);
    if (!phone || !input.name) throw new AppError('invalid', 'Give their name and MTN or Airtel number.');
    const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: input.name, phone, role: 'buyer' });
    const ticket = await this.newOwnerCode(tx, o, { holder: input.name, phone, partyId });
    await this.comms.send('ticket.transfer', { phone }, { from: o.ticket.holder, event: o.ev.name, link: this.site(`/tickets/t/${ticket.code}`) }, { type: 'event', id: o.ev.id }, { channels: ['sms', 'whatsapp'] });
    await this.log(ticket, `Transferred ${o.ticket.code} to a new holder`);
    return { status: 'done' as const, code: ticket.code };
  }

  async rename(tx: Tx, o: Owned, input: Change) {
    this.assertUsable(o);
    if (!input.name) throw new AppError('invalid', 'Give the new name.');
    const ticket = await this.newOwnerCode(tx, o, { holder: input.name });
    await this.log(ticket, `Changed the name on ${o.ticket.code}`);
    return { status: 'done' as const, code: ticket.code };
  }

  /** Gives one ticket (or one bundle) its own sale, so it can move or be refunded alone. */
  private async detach(tx: Tx, o: Owned): Promise<Sale> {
    const { sale, ticket } = o;
    if (sale.qty === 1) return sale;
    const siblings = await tx.select().from(tickets).where(eq(tickets.saleId, sale.id)).orderBy(asc(tickets.id));
    const per = siblings.length / sale.qty;
    const moving = [ticket, ...siblings.filter((t) => t.id !== ticket.id)].slice(0, per).map((t) => t.id);
    const unit = sale.total / BigInt(sale.qty);
    const { id: _, createdAt: __, updatedAt: ___, ...copy } = sale;
    const ref = await this.numbering.next(tx, sale.companyId, 'ticket');
    const [split] = await tx.insert(ticketSales).values({ ...copy, ref, orderRef: sale.orderRef ?? sale.ref, qty: 1, total: unit, version: 1 }).returning();
    await tx.update(ticketSales).set({ qty: sale.qty - 1, total: sale.total - unit, version: sale.version + 1 }).where(eq(ticketSales.id, sale.id));
    await tx.update(tickets).set({ saleId: split!.id }).where(inArray(tickets.id, moving));
    return split!;
  }

  private async request(tx: Tx, o: Owned, values: { type: Action; status: string; amount?: bigint; reason?: string; ticketTypeId?: string; partyId: string | null }) {
    const [open] = await tx
      .select({ id: eventRecords.id })
      .from(eventRecords)
      .where(and(eq(eventRecords.kind, 'request'), inArray(eventRecords.status, ['pending', 'awaiting-payment']), sql`${eventRecords.data}->>'ticketId' = ${o.ticket.id}`));
    if (open) throw new AppError('conflict', 'This ticket already has a request waiting.');
    const { type, status, amount, partyId, ...rest } = values;
    return this.ops.insert(tx, { eventId: o.ev.id, kind: 'request', title: `${type[0]!.toUpperCase()}${type.slice(1)} ${o.ticket.code}`, status, partyId, amount: amount ?? 0n, data: { ticketId: o.ticket.id, type, ...rest } });
  }

  private async assertRefundable(tx: Tx, o: Owned) {
    const policy = await policyOf(tx, o.ev.id);
    const hours = (o.ev.checkout as { refundsUntilHours?: number } | null)?.refundsUntilHours;
    const until = o.ev.startsAt.getTime() - (hours ?? 0) * 3_600_000;
    if (!policy.refunds || hours === undefined || this.clock.now().getTime() > until) throw new AppError('conflict', 'Refunds are closed for this event.');
  }

  async requestRefund(tx: Tx, o: Owned, input: Change, partyId: string | null) {
    this.assertUsable(o);
    await this.assertRefundable(tx, o);
    await this.request(tx, o, { type: 'refund', status: 'pending', amount: o.sale.total / BigInt(o.sale.qty), reason: input.reason, partyId });
    return { status: 'pending' as const };
  }

  /** To another category: free when it costs the same, paid when dearer. Cheaper swaps are refunds. */
  async upgrade(tx: Tx, o: Owned, input: Change, partyId: string | null) {
    this.assertUsable(o);
    if (!input.ticketTypeId || input.ticketTypeId === o.ticket.ticketTypeId) throw new AppError('invalid', 'Choose another ticket type.');
    const [type] = await tx.select().from(ticketTypes).where(and(eq(ticketTypes.id, input.ticketTypeId), eq(ticketTypes.eventId, o.ev.id)));
    if (!type || type.paused) throw new AppError('not-found', 'That ticket type is not available.');
    if ((await typeMeta(tx, type.id)).admits !== (await typeMeta(tx, o.ticket.ticketTypeId)).admits) throw new AppError('conflict', 'Bundles and single tickets cannot be swapped.');
    const diff = (await priceNow(tx, type, 1, this.clock.today())) - o.sale.total / BigInt(o.sale.qty);
    if (diff < 0n) throw new AppError('conflict', 'That ticket is cheaper. Ask for a refund instead.');
    if ((await availableOf(tx, type, this.clock.now())) < 1) throw new AppError('conflict', `${type.name} is sold out.`);
    if (diff === 0n) {
      await this.move(tx, o, type.id, 0n);
      return { status: 'done' as const };
    }
    return this.collect(tx, o, 'upgrade', type.id, diff, partyId);
  }

  /** The dearer ticket is paid for first; the move happens when the money arrives. */
  private async collect(tx: Tx, o: Owned, type: 'upgrade' | 'exchange', ticketTypeId: string, diff: bigint, partyId: string | null) {
    if (!this.payments) throw new AppError('conflict', 'Payments are not available.');
    const rec = await this.request(tx, o, { type, status: 'awaiting-payment', amount: diff, ticketTypeId, partyId });
    const intent = await this.payments.createIntent(systemUser(rec.id), { purpose: 'ticket-upgrade', subject: { type: 'event-record', id: rec.id }, method: 'momo', phone: o.sale.buyerPhone ?? undefined });
    await this.ops.set(tx, rec, { data: { ...rec.data, paymentId: intent.id } });
    return { status: 'awaiting-payment' as const, paymentId: intent.id, amount: diff };
  }

  /** A ticket type of another event, checked and priced, with that event locked. */
  private async target(tx: Tx, o: Owned, ticketTypeId: string): Promise<{ type: Type; ev: EventRow; price: bigint }> {
    const [type] = await tx.select().from(ticketTypes).where(eq(ticketTypes.id, ticketTypeId));
    if (!type || type.eventId === o.ticket.eventId) throw new AppError('invalid', 'Choose a ticket of another event.');
    const ev = await this.repo.event(tx, { id: type.eventId }, true);
    const today = this.clock.today();
    if (ev.status !== 'on-sale' || ev.endsAt <= this.clock.now() || type.paused || type.inviteOnly || today < type.salesStart || today > type.salesEnd) throw new AppError('conflict', 'That ticket is not on sale.');
    if ((await typeMeta(tx, type.id)).admits !== (await typeMeta(tx, o.ticket.ticketTypeId)).admits) throw new AppError('conflict', 'Bundles and single tickets cannot be swapped.');
    await assertUnseated(tx, ev.id, type.name);
    if ((await availableOf(tx, type, this.clock.now())) < 1) throw new AppError('conflict', `${type.name} is sold out.`);
    return { type, ev, price: (await priceNow(tx, type, 1, today)) + (await policyOf(tx, ev.id)).bookingFee };
  }

  /**
   * To another event: what was paid is credited. Dearer is paid first; cheaper pays the difference back,
   * after staff approval when the buyer asks (under the refund rules).
   */
  async exchange(tx: Tx, o: Owned, input: Change, partyId: string | null, byStaff: boolean) {
    this.assertUsable(o);
    if (!input.exchangeTo) throw new AppError('invalid', 'Choose the ticket to exchange for.');
    const { type, price } = await this.target(tx, o, input.exchangeTo);
    const diff = price - o.sale.total / BigInt(o.sale.qty);
    if (diff > 0n) return this.collect(tx, o, 'exchange', type.id, diff, partyId);
    if (diff < 0n && !byStaff) {
      await this.assertRefundable(tx, o);
      await this.request(tx, o, { type: 'exchange', status: 'pending', amount: -diff, ticketTypeId: type.id, reason: input.reason, partyId });
      return { status: 'pending' as const };
    }
    await this.swap(tx, o, type, diff);
    return { status: 'done' as const };
  }

  /** Moves one ticket (or bundle) to the other event; `diff` < 0 is money owed back, > 0 money just received. */
  private async swap(tx: Tx, o: Owned, type: Type, diff: bigint) {
    const sale = await this.detach(tx, o);
    if (diff < 0n) {
      const owed = { ...sale, total: -diff };
      if (!(await this.sendMoneyBack(tx, owed, 'Exchanged for a cheaper ticket')))
        await this.box.move(tx, { accountId: await this.box.accountId(tx, sale.method, sale.accountId), amount: -diff, direction: 'out', method: sale.method, counterparty: sale.buyerName, ledgerCode: LEDGER.salesReturns, vat: true, memo: `Exchange difference ${sale.ref}`, source: { type: 'ticket-refund', id: sale.id, ref: sale.ref } });
    }
    const [next] = await tx.update(ticketSales).set({ eventId: type.eventId, ticketTypeId: type.id, total: sale.total + diff, version: sale.version + 1 }).where(eq(ticketSales.id, sale.id)).returning();
    const ev = await this.repo.event(tx, { id: type.eventId });
    // New codes: the old QR must not open either event.
    for (const t of await tx.select().from(tickets).where(eq(tickets.saleId, sale.id)))
      await tx.update(tickets).set({ eventId: ev.id, ticketTypeId: type.id, code: ticketCode(ev.name), version: t.version + 1 }).where(eq(tickets.id, t.id));
    await this.log(o.ticket, `Exchanged ${o.ticket.code} for ${type.name} at ${ev.name}`);
    await this.box.sendTickets(tx, ev, next!.orderRef ?? next!.ref, (await tx.select({ code: tickets.code }).from(tickets).where(eq(tickets.saleId, sale.id))).map((t) => t.code), { sms: !!next!.buyerPhone, email: !!next!.buyerEmail });
    await this.tellWaiting(tx, o.ev);
    return next!;
  }

  private async move(tx: Tx, o: Owned, ticketTypeId: string, extra: bigint) {
    const sale = await this.detach(tx, o);
    const per = (await tx.select({ n: count() }).from(tickets).where(eq(tickets.saleId, sale.id)))[0]!.n;
    await tx.update(ticketSales).set({ ticketTypeId, total: sale.total + extra, version: sale.version + 1 }).where(eq(ticketSales.id, sale.id));
    await tx.update(tickets).set({ ticketTypeId }).where(eq(tickets.saleId, sale.id));
    await this.log(o.ticket, `Moved ${per} ticket(s) to another category`);
    return sale;
  }

  private async upgradePaid(tx: Tx, intent: Intent, b: Booking) {
    const rec = await this.ops.get(tx, intent.subjectId!, true);
    if (rec.status !== 'awaiting-payment') throw new AppError('conflict', `This change is ${rec.status}.`);
    const d = rec.data as { ticketId: string; ticketTypeId: string; type: Action };
    const o = await this.lock(tx, { id: d.ticketId });
    this.assertUsable(o);
    // Sold out since the request: the money stays in suspense for a refund.
    const sale = d.type === 'exchange' ? await this.swap(tx, o, (await this.target(tx, o, d.ticketTypeId)).type, intent.amount) : await this.move(tx, o, d.ticketTypeId, intent.amount);
    await this.box.move(tx, { method: b.method, counterparty: sale.buyerName, reference: b.reference, accountId: b.accountId, amount: intent.amount, direction: 'in', ledgerCode: LEDGER.tickets, vat: true, memo: `${d.type === 'exchange' ? 'Exchange' : 'Upgrade'} ${sale.ref} – ${o.ev.name}`, source: { type: 'ticket-sale', id: sale.id, ref: sale.ref } });
    await this.ops.set(tx, rec, { status: 'done' });
  }

  /** Provider-paid orders are refunded to the same wallet or card; cash and bank stay with the cashier. */
  private async sendMoneyBack(tx: Tx, sale: Sale, reason: string) {
    if (!this.payments) return false;
    const [order] = await tx.select().from(checkoutOrders).where(and(eq(checkoutOrders.kind, 'ticket'), eq(checkoutOrders.orderRef, sale.orderRef ?? sale.ref)));
    if (!order?.intentId) return false;
    const [intent] = await tx.select().from(paymentIntents).where(eq(paymentIntents.id, order.intentId));
    if (intent?.status !== 'succeeded' || !intent.providerRef || !['momo', 'airtel', 'card'].includes(intent.method)) return false;
    // Airtel only returns a whole payment.
    if (sale.total > intent.amount || (intent.method === 'airtel' && sale.total !== intent.amount)) return false;
    // The provider takes one refund per payment at a time.
    const [open] = await tx.select({ id: paymentIntents.id }).from(paymentIntents).where(and(eq(paymentIntents.purpose, 'refund'), eq(paymentIntents.subjectId, intent.id), inArray(paymentIntents.status, ['created', 'pending'])));
    if (open) throw new AppError('conflict', 'An earlier refund on this order is still on its way. Try again when it has gone through.');
    await this.payments.refund(systemUser(sale.id), intent.id, { amount: sale.total, reason } as Parameters<PaymentsService['refund']>[2]);
    return true;
  }

  /** Voids one ticket's sale and returns its money, then tells the waiting list. */
  private async refundTicket(tx: Tx, o: Owned, reason: string) {
    const [used] = await tx.select({ id: checkIns.id }).from(checkIns).where(eq(checkIns.ticketId, o.ticket.id)).limit(1);
    if (used) throw new AppError('conflict', 'This ticket was already used at the door.');
    const sale = await this.detach(tx, o);
    await this.box.postRefund(tx, sale, reason);
    await this.tellWaiting(tx, o.ev);
  }

  private async tellWaiting(tx: Tx, ev: EventRow) {
    const waiting = await tx.select().from(eventRecords).where(and(eq(eventRecords.eventId, ev.id), eq(eventRecords.kind, 'notify'), eq(eventRecords.status, 'waiting'))).orderBy(asc(eventRecords.createdAt)).limit(5);
    for (const w of waiting) {
      await this.comms.send('event.changed', { phone: w.data.phone as string }, { event: ev.name, body: `Tickets are available: ${this.site(`/tickets/events/${ev.slug}`)}` }, { type: 'event', id: ev.id }, { channels: ['sms'] });
      await this.ops.set(tx, w, { status: 'told' });
    }
  }

  /* ---------------------------------------------------------------- staff */

  act(user: SessionUser, code: string, action: Action, input: Change) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const o = await this.lock(tx, { code });
      switch (action) {
        case 'transfer':
          return this.transfer(tx, o, input);
        case 'name-change':
          return this.rename(tx, o, input);
        case 'upgrade':
          return this.upgrade(tx, o, input, o.sale.partyId);
        case 'exchange':
          return this.exchange(tx, o, input, o.sale.partyId, true);
        case 'refund':
          assertOpen(o.ev);
          await this.refundTicket(tx, o, input.reason ?? 'Refunded at the desk');
          return { status: 'refunded' as const };
      }
    });
  }

  decide(user: SessionUser, id: string, approve: boolean, reason?: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const rec = await this.ops.get(tx, id, true);
      const step = KINDS.request.actions![approve ? 'approve' : 'reject']!;
      if (rec.kind !== 'request' || !step.from.includes(rec.status)) throw new AppError('conflict', `This request is ${rec.status}.`);
      if (approve) {
        const o = await this.lock(tx, { id: rec.data.ticketId as string });
        if (rec.data.type === 'exchange') {
          this.assertUsable(o);
          const { type, price } = await this.target(tx, o, rec.data.ticketTypeId as string);
          const diff = price - o.sale.total / BigInt(o.sale.qty);
          if (diff > 0n) throw new AppError('conflict', 'The price went up since they asked. Reject this and let them choose again.');
          await this.swap(tx, o, type, diff);
        } else await this.refundTicket(tx, o, (rec.data.reason as string) || 'Refund approved');
      }
      const next = await this.ops.set(tx, rec, { status: step.to, data: { ...rec.data, decision: reason } });
      if (rec.partyId) await this.comms.send('event.changed', { partyId: rec.partyId }, { event: rec.title, body: approve ? `Your ${String(rec.data.type)} was approved.` : `Your request was declined. ${reason ?? ''}` }, { type: 'event', id: rec.eventId! });
      return clean(next);
    });
  }

  /* ---------------------------------------------------------------- gate */

  private async inside(tx: Tx, eventId: string) {
    const { rows } = await tx.execute<{ key: string; gate: string }>(sql`
      select key, gate from (
        select distinct on (key) key, dir, gate from (
          select ticket_id::text as key, 'in' as dir, gate, at from events.check_ins where event_id = ${eventId} and not conflict
          union all
          select coalesce(ticket_id, record_id)::text, dir::text, gate, at from events.gate_movements where event_id = ${eventId}
        ) m order by key, at desc
      ) last where dir = 'in'`);
    return rows;
  }

  /** One scan at a gate: tickets (with re-entry and day passes), accreditation badges and guest codes. */
  async gate(user: SessionUser, slug: string, scan: z.output<typeof gateBody>) {
    assertEvents(user, 'check-in');
    const code = scan.code.trim().toUpperCase();
    const result = /^(PASS|GST)-/.test(code) ? await this.badgeGate(slug, code, scan) : await this.ticketGate(user, slug, scan);
    return { ...result, occupancy: (await this.occupancy(user, slug)).total };
  }

  private movement(tx: Tx, eventId: string, scan: z.output<typeof gateBody>, subject: { ticketId?: string; recordId?: string }) {
    return tx.insert(gateMovements).values({ ...who(), eventId, ...subject, dir: scan.dir, gate: scan.gate, deviceId: scan.deviceId, at: this.clock.now() });
  }

  private badgeGate(slug: string, code: string, scan: z.output<typeof gateBody>) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      assertOpen(ev);
      const [rec] = await tx.select().from(eventRecords).where(and(eq(eventRecords.code, code), eq(eventRecords.eventId, ev.id))).for('update');
      if (!rec) return { verdict: 'not-found' as const };
      const holder = { name: rec.title, role: (rec.data.role ?? rec.data.category) as string, photo: rec.data.photo as string | undefined };
      if (rec.kind === 'pass' ? rec.status !== 'active' : !['invited', 'accepted'].includes(rec.status)) return { verdict: 'not-allowed' as const, holder };
      const zones = (rec.data.zones as string[] | undefined) ?? [];
      if (zones.length) {
        const gates = (await tx.select().from(eventRecords).where(inArray(eventRecords.id, zones))).flatMap((z) => (z.data.gates as string[] | undefined) ?? []);
        if (gates.length && !gates.includes(scan.gate)) return { verdict: 'wrong-gate' as const, holder };
      }
      const isIn = (await this.inside(tx, ev.id)).some((x) => x.key === rec.id);
      if (scan.dir === 'in' && isIn) return { verdict: 'already-used' as const, holder };
      if (scan.dir === 'out' && !isIn) return { verdict: 'not-inside' as const, holder };
      await this.movement(tx, ev.id, scan, { recordId: rec.id });
      return { verdict: 'valid' as const, holder };
    });
  }

  private async ticketGate(user: SessionUser, slug: string, scan: z.output<typeof gateBody>) {
    const found = await this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      assertOpen(ev);
      const parsed = parseScan(scan.code);
      const [ticket] = await tx.select().from(tickets).where('code' in parsed ? eq(tickets.code, parsed.code) : eq(tickets.id, parsed.ticketId));
      if (!ticket || ticket.eventId !== ev.id) return { ev, ticket: undefined };
      const meta = await typeMeta(tx, ticket.ticketTypeId);
      const [type] = await tx.select({ name: ticketTypes.name }).from(ticketTypes).where(eq(ticketTypes.id, ticket.ticketTypeId));
      return { ev, ticket, meta, type: type!.name };
    });
    const { ev, ticket, meta, type } = found;
    const today = this.clock.today();
    const holder = ticket && { name: ticket.holder, role: type! };
    if (ticket && meta!.days.length && !meta!.days.includes(today)) return { verdict: 'wrong-day' as const, holder };
    if (ticket && (ticket.status === 'used' || scan.dir === 'out')) {
      return this.tx.withTx(async (tx) => {
        await this.repo.event(tx, { id: ev.id }, true);
        const isIn = (await this.inside(tx, ev.id)).some((x) => x.key === ticket.id);
        if (scan.dir === 'out') {
          if (!isIn) return { verdict: 'not-inside' as const, holder };
          await this.movement(tx, ev.id, scan, { ticketId: ticket.id });
          return { verdict: 'valid' as const, holder };
        }
        const [last] = await tx.select({ at: gateMovements.at }).from(gateMovements).where(eq(gateMovements.ticketId, ticket.id)).orderBy(desc(gateMovements.at)).limit(1);
        const [first] = await tx.select({ at: checkIns.at }).from(checkIns).where(and(eq(checkIns.ticketId, ticket.id), eq(checkIns.conflict, false)));
        const newDay = meta!.days.length > 0 && kigaliDate(last?.at ?? first!.at) < today;
        if (!newDay && (isIn || !(await policyOf(tx, ev.id)).reentry)) return { verdict: 'already-used' as const, holder };
        await this.movement(tx, ev.id, scan, { ticketId: ticket.id });
        return { verdict: 'valid' as const, reentry: true, holder };
      });
    }
    // First admission: the same rules, locks and audit as the check-in screen.
    const r = await this.door.checkIn(user, slug, { code: scan.code, gate: scan.gate, deviceId: scan.deviceId });
    return { verdict: r.verdict, holder };
  }

  occupancy(user: SessionUser, slug: string) {
    assertEvents(user, 'check-in');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const inside = await this.inside(tx, ev.id);
      const zones = await tx.select().from(eventRecords).where(and(eq(eventRecords.eventId, ev.id), eq(eventRecords.kind, 'zone'), ne(eventRecords.status, 'archived')));
      const since = new Date(this.clock.now().getTime() - 15 * 60_000).toISOString();
      const { rows: rate } = await tx.execute<{ gate: string; scans: number }>(sql`select gate, count(*)::int as scans from events.check_ins where event_id = ${ev.id} and at >= ${since} group by gate order by gate`);
      const level = (n: number, cap: number) => (cap && n >= cap ? 'full' : cap && n >= cap * 0.9 ? 'near' : 'ok');
      return {
        total: inside.length,
        capacity: ev.capacity,
        alert: level(inside.length, ev.capacity),
        zones: zones.map((z) => {
          const gates = (z.data.gates as string[] | undefined) ?? [];
          const n = inside.filter((i) => gates.includes(i.gate)).length;
          return { id: z.id, name: z.title, inside: n, capacity: Number(z.data.capacity), alert: level(n, Number(z.data.capacity)) };
        }),
        gates: rate.map((r) => ({ gate: r.gate, scansPerMinute: Math.round((r.scans / 15) * 10) / 10 })),
      };
    });
  }

  /* ---------------------------------------------------------------- public (no personal data) */

  private async published(tx: Tx, slug: string) {
    const ev = await this.repo.event(tx, { slug });
    if (!['on-sale', 'postponed'].includes(ev.status)) throw new AppError('not-found', 'Event not found.');
    return ev;
  }

  notifyMe(slug: string, input: z.output<typeof notifyBody>) {
    const phone = normalizeRwPhone(input.phone);
    if (!phone) throw new AppError('invalid', 'Enter a valid MTN or Airtel number (07X XXX XXXX).');
    return this.tx.withTx(async (tx) => {
      const ev = await this.published(tx, slug);
      const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: phone, phone, role: 'buyer' });
      const [had] = await tx.select({ id: eventRecords.id }).from(eventRecords).where(and(eq(eventRecords.eventId, ev.id), eq(eventRecords.kind, 'notify'), eq(eventRecords.partyId, partyId), eq(eventRecords.status, 'waiting')));
      if (!had) await this.ops.insert(tx, { eventId: ev.id, kind: 'notify', title: 'Waiting for tickets', status: 'waiting', partyId, data: { phone, ticketTypeId: input.ticketTypeId } });
      return { ok: true };
    });
  }

  private async passInfo(tx: Tx, code: string) {
    const [row] = await tx
      .select({ ticket: tickets, ev: events, type: ticketTypes.name, saleStatus: ticketSales.status })
      .from(tickets)
      .innerJoin(events, eq(events.id, tickets.eventId))
      .innerJoin(ticketTypes, eq(ticketTypes.id, tickets.ticketTypeId))
      .innerJoin(ticketSales, eq(ticketSales.id, tickets.saleId))
      .where(eq(tickets.code, code.trim().toUpperCase()));
    if (!row) throw new AppError('not-found', 'Ticket not found.');
    const [company] = await tx.select({ name: companyProfile.name }).from(companyProfile);
    const qr = qrToken(this.config.get('TICKET_QR_SECRET', { infer: true }), row.ticket);
    const info: PassInfo = { code: row.ticket.code, qr, eventName: row.ev.name, venue: row.ev.venue, startsAt: row.ev.startsAt, type: row.type, company: company?.name ?? 'PEC' };
    return { ...row, info, status: row.saleStatus === 'paid' ? row.ticket.status : row.saleStatus };
  }

  /** The code is the secret: it only ever travels to the holder. No names or numbers come back. */
  publicTicket(code: string) {
    return this.tx.withTx(async (tx) => {
      const p = await this.passInfo(tx, code);
      const siblings = await tx
        .select({ code: tickets.code })
        .from(tickets)
        .where(and(eq(tickets.saleId, p.ticket.saleId), ne(tickets.id, p.ticket.id), eq(tickets.status, 'valid'), p.ticket.partyId ? eq(tickets.partyId, p.ticket.partyId) : isNull(tickets.partyId)));
      return { code: p.info.code, qr: p.info.qr, eventName: p.info.eventName, startsAt: p.info.startsAt, venue: p.info.venue, type: p.info.type, status: p.status, others: siblings.map((s) => s.code), walletUrl: `/api/public/v1/tickets/${p.info.code}/wallet/apple` };
    });
  }

  async wallet(code: string, kind: 'apple' | 'google') {
    const p = await this.tx.withTx(async (tx) => {
      const p = await this.passInfo(tx, code);
      if (p.status !== 'valid') throw new AppError('conflict', `This ticket is ${p.status}.`);
      return p;
    });
    // Signing runs openssl: not inside the transaction.
    const get = (k: `APPLE_WALLET_${'CERT' | 'KEY' | 'WWDR' | 'PASS_TYPE' | 'TEAM'}` | `GOOGLE_WALLET_${'ISSUER_ID' | 'EMAIL' | 'PRIVATE_KEY'}`) => this.config.get(k, { infer: true })?.replaceAll('\\n', '\n');
    if (kind === 'apple') {
      const [cert, key, wwdr, passType, team] = [get('APPLE_WALLET_CERT'), get('APPLE_WALLET_KEY'), get('APPLE_WALLET_WWDR'), get('APPLE_WALLET_PASS_TYPE'), get('APPLE_WALLET_TEAM')];
      return { file: await pkpass(p.info, cert && key && wwdr && passType && team ? { cert, key, wwdr, passType, team } : undefined) };
    }
    const [issuerId, email, privateKey] = [get('GOOGLE_WALLET_ISSUER_ID'), get('GOOGLE_WALLET_EMAIL'), get('GOOGLE_WALLET_PRIVATE_KEY')];
    return { json: googlePass(p.info, issuerId && email && privateKey ? { issuerId, email, privateKey } : undefined) };
  }

  /** Tickets of a checkout order, for the confirmation page (the token is the buyer's secret). */
  orderTickets(token: string) {
    return this.tx.withTx(async (tx) => {
      const [order] = await tx.select().from(checkoutOrders).where(and(eq(checkoutOrders.token, token), eq(checkoutOrders.kind, 'ticket')));
      if (!order) throw new AppError('not-found', 'Order not found.');
      const rows = await tx
        .select({ code: tickets.code })
        .from(tickets)
        .innerJoin(ticketSales, eq(ticketSales.id, tickets.saleId))
        .where(and(eq(ticketSales.orderRef, order.orderRef), eq(tickets.status, 'valid'), isNull(tickets.partyId)));
      return { codes: rows.map((r) => r.code) };
    });
  }

  /* guest RSVP, keep-or-refund and survey links */
  private async byCode(tx: Tx, code: string) {
    const [rec] = await tx.select().from(eventRecords).where(and(eq(eventRecords.code, code), inArray(eventRecords.kind, ['guest', 'choice', 'survey']))).for('update');
    if (!rec) throw new AppError('not-found', 'This link is not valid.');
    return { rec, ev: await this.repo.event(tx, { id: rec.eventId! }) };
  }

  private face(rec: Rec, ev: EventRow) {
    return { kind: rec.kind as 'guest' | 'choice' | 'survey', status: rec.status, eventName: ev.name, startsAt: ev.startsAt, venue: ev.venue };
  }

  link(code: string) {
    return this.tx.withTx(async (tx) => {
      const { rec, ev } = await this.byCode(tx, code);
      return this.face(rec, ev);
    });
  }

  answer(code: string, input: z.output<typeof answerBody>) {
    return this.tx.withTx(async (tx) => {
      const { rec, ev } = await this.byCode(tx, code);
      let values: Parameters<OpsService['set']>[2];
      if (rec.kind === 'guest') {
        if (!['invited', 'accepted', 'declined'].includes(rec.status) || (input.answer !== 'accept' && input.answer !== 'decline')) throw new AppError('conflict', 'This invitation can no longer be answered.');
        values = { status: input.answer === 'accept' ? 'accepted' : 'declined' };
      } else if (rec.kind === 'survey') {
        if (rec.status !== 'sent' || input.score === undefined) throw new AppError('conflict', 'This survey was already answered.');
        values = { status: 'answered', data: { ...rec.data, score: input.score, comment: input.comment } };
      } else {
        if (rec.status !== 'asked' || (input.answer !== 'keep' && input.answer !== 'refund')) throw new AppError('conflict', 'You already answered.');
        if (input.answer === 'refund') await this.refundOrder(tx, ev, rec.data.orderRef as string);
        values = { status: input.answer === 'keep' ? 'keep' : 'refunded' };
      }
      return this.face(await this.ops.set(tx, rec, values), ev);
    });
  }

  /** A moved date gives every buyer their money back on request, no approval. */
  private async refundOrder(tx: Tx, ev: EventRow, orderRef: string) {
    assertOpen(ev);
    const sales = await tx.select().from(ticketSales).where(and(or(eq(ticketSales.orderRef, orderRef), eq(ticketSales.ref, orderRef)), eq(ticketSales.eventId, ev.id), eq(ticketSales.status, 'paid'))).for('update');
    for (const sale of sales) await this.box.postRefund(tx, sale, 'Buyer chose a refund after the date changed');
  }

  /* ---------------------------------------------------------------- account (the signed-in party) */

  /** Mine: transferred to me, or bought by me and not passed on. */
  private mine() {
    const me = AccountContext.require().partyId;
    return or(eq(tickets.partyId, me), and(isNull(tickets.partyId), eq(ticketSales.partyId, me)));
  }

  private myRows(tx: Tx, extra = sql`true`) {
    return tx
      .select({ id: tickets.id, code: tickets.code, holder: tickets.holder, status: tickets.status, eventName: events.name, startsAt: events.startsAt, type: ticketTypes.name })
      .from(tickets)
      .innerJoin(ticketSales, eq(ticketSales.id, tickets.saleId))
      .innerJoin(events, eq(events.id, tickets.eventId))
      .innerJoin(ticketTypes, eq(ticketTypes.id, tickets.ticketTypeId))
      .where(and(this.mine(), ne(ticketSales.status, 'pending'), extra))
      .orderBy(desc(events.startsAt))
      .limit(200);
  }

  async myTickets(id?: string) {
    return this.tx.withTx(async (tx) => {
      const rows = (await this.myRows(tx, id ? eq(tickets.id, id) : sql`true`)).map((r) => ({ ...r, url: this.site(`/tickets/t/${r.code}`) }));
      if (!id) return { items: rows, nextCursor: null };
      if (!rows[0]) throw new AppError('not-found', 'Ticket not found.');
      // The account screen fills its "Upgrade to" list from this.
      const [t] = await tx.select().from(tickets).where(eq(tickets.id, id));
      const types = await tx.select().from(ticketTypes).where(and(eq(ticketTypes.eventId, t!.eventId), ne(ticketTypes.id, t!.ticketTypeId), eq(ticketTypes.paused, false), eq(ticketTypes.inviteOnly, false)));
      const others = await tx
        .select({ id: ticketTypes.id, name: ticketTypes.name, price: ticketTypes.price, event: events.name })
        .from(ticketTypes)
        .innerJoin(events, eq(events.id, ticketTypes.eventId))
        .where(and(ne(events.id, t!.eventId), eq(events.status, 'on-sale'), gte(events.endsAt, this.clock.now()), eq(ticketTypes.paused, false), eq(ticketTypes.inviteOnly, false)))
        .orderBy(asc(events.startsAt))
        .limit(100);
      return {
        ...rows[0],
        options: {
          ticketTypeId: types.map((x) => ({ value: x.id, label: `${x.name} (${x.price} RWF)` })),
          exchangeTo: others.map((x) => ({ value: x.id, label: `${x.event} – ${x.name} (${x.price} RWF)` })),
        },
      };
    });
  }

  myAction(ticketId: string, action: Action, input: Change) {
    const partyId = AccountContext.require().partyId;
    return this.tx.withTx(async (tx) => {
      const [own] = await this.myRows(tx, eq(tickets.id, ticketId));
      if (!own) throw new AppError('not-found', 'Ticket not found.');
      const o = await this.lock(tx, { id: ticketId });
      if (action === 'transfer') return this.transfer(tx, o, input);
      if (action === 'name-change') return this.rename(tx, o, input);
      if (action === 'upgrade') return this.upgrade(tx, o, input, partyId);
      // Money goes back to whoever paid, so only they may ask.
      if (o.sale.partyId !== partyId) throw new AppError('forbidden', 'Only the person who bought the ticket can ask for a refund.');
      return action === 'exchange' ? this.exchange(tx, o, input, partyId, false) : this.requestRefund(tx, o, input, partyId);
    });
  }

  myRequests() {
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select({ id: eventRecords.id, data: eventRecords.data, status: eventRecords.status, date: eventRecords.createdAt, eventName: events.name })
        .from(eventRecords)
        .innerJoin(events, eq(events.id, eventRecords.eventId))
        .where(and(partyScope(eventRecords.partyId), eq(eventRecords.kind, 'request')))
        .orderBy(desc(eventRecords.createdAt))
        .limit(200);
      return { items: rows.map(({ data, ...r }) => ({ ...r, kind: data.type })), nextCursor: null };
    });
  }

  myWaitlist() {
    return this.tx.withTx(async (tx) => {
      const items = await tx
        .select({ id: eventRecords.id, status: eventRecords.status, date: eventRecords.createdAt, eventName: events.name })
        .from(eventRecords)
        .innerJoin(events, eq(events.id, eventRecords.eventId))
        .where(and(partyScope(eventRecords.partyId), eq(eventRecords.kind, 'notify'), ne(eventRecords.status, 'cancelled')))
        .limit(200);
      return { items, nextCursor: null };
    });
  }

  leaveWaitlist(id: string) {
    return this.tx.withTx(async (tx) => {
      const [rec] = await tx.update(eventRecords).set({ status: 'cancelled' }).where(and(eq(eventRecords.id, id), partyScope(eventRecords.partyId), eq(eventRecords.kind, 'notify'))).returning();
      if (!rec) throw new AppError('not-found', 'Not on the waiting list.');
    });
  }
}
