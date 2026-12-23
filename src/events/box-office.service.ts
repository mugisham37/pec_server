import { linkParty } from '../parties/link.js';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CommsService } from '../comms/comms.service.js';
import { and, eq, gt, gte, inArray, isNull, sql } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { accounts, checkIns, companyProfile, events, holds, tickets, ticketSales, ticketTypes } from '../database/schema/index.js';
import { at } from '../domain/dates.js';
import { REFUND_THRESHOLD } from '../domain/rules.js';
import { accountFor } from '../finance/finance.shared.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService, type MoneyMovement } from '../finance/ledger/ledger.service.js';
import { ApprovalHandlerRegistry, type ApprovalSubjectHandler } from '../shared/approvals/handlers.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { assertEvents, assertOpen } from './context.js';
import { admitsOf, priceNow } from './ops/policy.js';
import { clean, EventsRepository, eventView, type EventRow } from './events.repository.js';
import { otherIncomeOf, qrToken, splitVat, summary, ticketCode } from './events.rules.js';
import type { OrderInput } from './events.schemas.js';

declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    /** SMS to ticket buyers: all of an event's paid holders, or one order. */
    'events.holder-sms': { eventId: string; message: string; orderRef?: string };
    'events.holder-email': { eventId: string; subject: string; message: string; orderRef?: string };
  }
}

type Sale = typeof ticketSales.$inferSelect;
type Method = Sale['method'];
const { tickets: TICKETS, salesReturns: RETURNS, otherIncome: OTHER_INCOME, vat: VAT } = LEDGER;
const DEFAULT_ACCOUNT: Record<Method, string> = { cash: 'petty-cash', momo: 'mtn-momo', airtel: 'airtel-money', card: 'equity-operations', bank: 'bk-main' };

/** Everything here that moves money does it through LedgerService, in the same transaction. */
@Injectable()
export class BoxOfficeService implements ApprovalSubjectHandler, OnModuleInit {
  readonly type = 'refund';

  constructor(
    private readonly tx: TxService,
    private readonly repo: EventsRepository,
    private readonly ledger: LedgerService,
    private readonly approvals: ApprovalsService,
    private readonly registry: ApprovalHandlerRegistry,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly numbering: NumberingService,
    private readonly outbox: OutboxService,
    private readonly handlers: DomainEventHandlers,
    private readonly comms: CommsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    this.registry.register(this);
    this.handlers.on('events.holder-sms', 'events-sms', async (m) => {
      const phones = await this.tx.withTx((tx) => this.phones(tx, m.eventId, m.orderRef));
      // One transaction, so a retried job can't text half of them twice.
      await this.tx.withTx(async () => {
        for (const phone of phones) await this.comms.send('event.changed', { phone }, {}, { type: 'event', id: m.eventId }, { channels: ['sms'], text: m.message });
      });
    });
    this.handlers.on('events.holder-email', 'events-email', async (m) => {
      const emails = await this.tx.withTx((tx) => this.emails(tx, m.eventId, m.orderRef));
      await this.tx.withTx(async () => {
        for (const email of emails) await this.comms.send('event.changed', { email }, {}, { type: 'event', id: m.eventId }, { channels: ['email'], subject: m.subject, text: m.message });
      });
    });
  }

  private async phones(tx: Tx, eventId: string, orderRef?: string) {
    const rows = await tx
      .selectDistinct({ phone: ticketSales.buyerPhone })
      .from(ticketSales)
      .where(and(eq(ticketSales.eventId, eventId), eq(ticketSales.status, 'paid'), orderRef ? eq(ticketSales.orderRef, orderRef) : undefined));
    return rows.flatMap((r) => (r.phone ? [r.phone] : []));
  }

  private async emails(tx: Tx, eventId: string, orderRef?: string) {
    const rows = await tx
      .selectDistinct({ email: ticketSales.buyerEmail })
      .from(ticketSales)
      .where(and(eq(ticketSales.eventId, eventId), eq(ticketSales.status, 'paid'), orderRef ? eq(ticketSales.orderRef, orderRef) : undefined));
    return rows.flatMap((r) => (r.email ? [r.email] : []));
  }

  /** Sends the order's e-ticket link on every channel the buyer gave; comms delivers after commit. */
  async sendTickets(tx: Tx, ev: EventRow, orderRef: string, codes: string[], via: { sms: boolean; email: boolean }) {
    if (!codes.length || (!via.sms && !via.email)) return;
    const [sale] = await tx.select({ phone: ticketSales.buyerPhone, email: ticketSales.buyerEmail, partyId: ticketSales.partyId }).from(ticketSales).where(eq(ticketSales.orderRef, orderRef)).limit(1);
    const link = `${this.config.get('SITE_ORIGIN', { infer: true })}/tickets/t/${codes[0]}`;
    await this.comms.send(
      'ticket.issued',
      { phone: via.sms ? sale?.phone : undefined, email: via.email ? sale?.email : undefined },
      { event: ev.name, ref: orderRef, link },
      { type: 'event', id: ev.id },
      { channels: ['sms', 'email', 'whatsapp'] },
    );
  }

  private async codes(tx: Tx, saleIds: string[]) {
    const rows = await tx.select({ code: tickets.code }).from(tickets).where(and(inArray(tickets.saleId, saleIds), eq(tickets.status, 'valid')));
    return rows.map((r) => r.code);
  }

  resendSms(user: SessionUser, orderRef: string) {
    assertEvents(user, 'sell');
    return this.tx.withTx(async (tx) => {
      const sales = await tx.select().from(ticketSales).where(and(eq(ticketSales.orderRef, orderRef), eq(ticketSales.status, 'paid')));
      if (!sales.length) throw new AppError('not-found', 'No paid order with this number.');
      const sale = sales[0]!;
      if (!sale.buyerPhone) throw new AppError('invalid', 'This order has no phone number.');
      const ev = await this.repo.event(tx, { id: sale.eventId });
      const codes = await this.codes(tx, sales.map((x) => x.id));
      if (!codes.length) throw new AppError('conflict', 'This order has no valid tickets left.');
      await this.sendTickets(tx, ev, orderRef, codes, { sms: true, email: false });
      await this.logSale(sale, `Resent tickets of ${orderRef} by SMS`);
      return { queued: true };
    });
  }

  async accountId(tx: Tx, method: Method, id?: string | null) {
    const [account] = await tx
      .select({ id: accounts.id })
      .from(accounts)
      .where(id ? eq(accounts.id, id) : and(eq(accounts.slug, DEFAULT_ACCOUNT[method]), isNull(accounts.deletedAt)));
    if (account) return account.id;
    if (id) throw new AppError('invalid', 'Choose the account the money goes to.');
    // Companies name their accounts freely: fall back to the method's kind of account.
    return accountFor(tx, method);
  }

  /** Money in/out of an account against `ledgerCode`, with the VAT inside the amount moved to VAT payable. */
  async move(
    tx: Tx,
    m: Pick<MoneyMovement, 'accountId' | 'amount' | 'direction' | 'ledgerCode' | 'memo' | 'source' | 'method' | 'counterparty' | 'reference'> & { vat?: boolean },
  ) {
    const date = this.clock.today();
    const { vat: taxable, ...movement } = m;
    const { transactionId } = await this.ledger.moveMoney(tx, { ...movement, date, departmentId: 'events' });
    const vat = taxable ? splitVat(m.amount).vat : 0n;
    if (!vat) return transactionId;
    const [from, to] = m.direction === 'in' ? [m.ledgerCode, VAT] : [VAT, m.ledgerCode];
    await this.ledger.post(tx, {
      date,
      memo: `VAT · ${m.memo}`,
      source: m.source,
      lines: [
        { account: from, debit: vat, departmentId: 'events' },
        { account: to, credit: vat, departmentId: 'events' },
      ],
    });
    return transactionId;
  }

  private logSale(sale: { id: string; ref: string }, summaryText: string, action: 'create' | 'update' = 'update', reason?: string) {
    return this.audit.record({ action, entity: 'ticket-sale', entityId: sale.id, entityRef: sale.ref, summary: summaryText, reason, module: 'events' });
  }

  private withQr(ticket: typeof tickets.$inferSelect) {
    return { ...clean(ticket), qr: qrToken(this.config.get('TICKET_QR_SECRET', { infer: true }), ticket) };
  }

  /** One checkout: stock, limits and reference checked under the event's lock, then sales, tickets and ledger. */
  sell(user: SessionUser, slug: string, input: OrderInput) {
    assertEvents(user, 'sell');
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      if (ev.status !== 'on-sale' || ev.endsAt <= this.clock.now()) throw new AppError('conflict', `${ev.name} isn't on sale.`);
      const wanted = new Map<string, number>();
      for (const l of input.lines) if (l.qty) wanted.set(l.ticketTypeId, (wanted.get(l.ticketTypeId) ?? 0) + l.qty);
      if (!wanted.size) throw new AppError('invalid', 'Pick a ticket category and quantity.');

      const sm = summary(ev, await this.repo.snapshot(tx, [ev.id]));
      const comp = input.comp;
      const corporate = !comp && input.channel === 'corporate';
      const method: Method = comp ? 'cash' : corporate ? 'bank' : input.method;
      if (comp) {
        const max = (ev.checkout as { comps?: number } | null)?.comps ?? 0;
        const want = [...wanted.values()].reduce((a, b) => a + b, 0);
        if (sm.comps + want > max) throw new AppError('conflict', `Only ${Math.max(0, max - sm.comps)} complimentary tickets left for this event.`);
      }
      const reference = comp ? undefined : input.reference || undefined;
      if (reference && method !== 'cash') {
        // The same MoMo message must not pay two orders, even for two events at once.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`ticket-ref:${companyId}:${reference.toUpperCase()}`}, 0))`);
        const [dup] = await tx
          .select({ orderRef: ticketSales.orderRef })
          .from(ticketSales)
          .where(sql`upper(${ticketSales.reference}) = ${reference.toUpperCase()}`)
          .limit(1);
        if (dup) throw new AppError('conflict', `This reference was already used on order ${dup.orderRef}.`);
      }

      // Walk-ins with no phone or email get no party record.
      const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: input.buyerName, phone: input.buyerPhone, email: input.buyerEmail, role: 'buyer' }, { onlyIfReachable: true });
      const sales: Sale[] = [];
      const issued: (typeof tickets.$inferSelect)[] = [];
      for (const [ticketTypeId, qty] of wanted) {
        const line = sm.byType.find((b) => b.ticketType.id === ticketTypeId);
        if (!line) throw new AppError('not-found', 'Ticket category not found.');
        const type = line.ticketType as typeof ticketTypes.$inferSelect;
        if (type.paused) throw new AppError('conflict', `${type.name} sales are paused.`);
        if (this.clock.today() > type.salesEnd) throw new AppError('conflict', `${type.name} sales ended on ${type.salesEnd}.`);
        const [{ held }] = await tx
          .select({ held: sql<number>`coalesce(sum(${holds.qty}), 0)`.mapWith(Number) })
          .from(holds)
          .where(and(eq(holds.ticketTypeId, ticketTypeId), eq(holds.status, 'active'), gt(holds.expiresAt, this.clock.now())));
        const left = Math.max(0, line.left - held);
        if (qty > left) throw new AppError('conflict', left ? `Only ${left} ${type.name} tickets left.` : `${type.name} is sold out.`);
        if (type.maxPerOrder && qty > type.maxPerOrder) throw new AppError('invalid', `Max ${type.maxPerOrder} per order.`);
        const total = comp ? 0n : BigInt(qty) * (await priceNow(tx, type, qty, this.clock.today()));
        const accountId = total && !corporate ? await this.accountId(tx, method, input.accountId) : null;
        const ref = await this.numbering.next(tx, companyId, 'ticket');
        const [sale] = await tx
          .insert(ticketSales)
          .values({
            companyId,
            createdBy: user.userId,
            ref,
            eventId: ev.id,
            ticketTypeId,
            qty,
            total,
            method,
            channel: comp ? 'comp' : input.channel,
            orderRef: sales[0]?.ref ?? ref,
            reference,
            accountId,
            note: comp ? `Complimentary: ${comp.reason}` : input.note,
            buyerName: input.buyerName,
            buyerPhone: input.buyerPhone,
            buyerEmail: input.buyerEmail,
            partyId,
            soldAt: this.clock.now(),
            sellerId: user.userId,
            status: corporate ? 'pending' : 'paid',
          })
          .returning();
        if (accountId) {
          const transactionId = await this.move(tx, {
            method,
            counterparty: sale.buyerName,
            reference,
            accountId,
            amount: total,
            direction: 'in',
            ledgerCode: TICKETS,
            vat: true,
            memo: `${qty} × ${type.name} – ${ev.name}`,
            source: { type: 'ticket-sale', id: sale.id, ref },
          });
          await tx.update(ticketSales).set({ transactionId }).where(eq(ticketSales.id, sale.id));
          sale.transactionId = transactionId;
        }
        issued.push(...(await this.issue(tx, ev, sale)));
        const seats = input.lines.filter((l) => l.ticketTypeId === ticketTypeId).flatMap((l) => l.seatIds ?? []);
        if (seats.length) await this.takeSeats(tx, ev.id, ticketTypeId, sales[0]?.ref ?? ref, seats, qty);
        sales.push(sale);
      }
      const orderRef = sales[0].ref;
      await this.logSale({ id: sales[0].id, ref: orderRef }, `${comp ? 'Issued' : 'Sold'} ${issued.length} tickets for ${ev.name}`, 'create', comp?.reason);
      if (!corporate) await this.sendTickets(tx, ev, orderRef, issued.map((t) => t.code), { sms: !!(input.sms && input.buyerPhone), email: !!input.buyerEmail });
      return { orderRef, sales: sales.map(clean), tickets: issued.map((t) => this.withQr(t)), total: sales.reduce((n, x) => n + x.total, 0n) };
    });
  }

  /** Seats sold over the counter are kept as converted holds, which is what the public seat map reads. */
  private async takeSeats(tx: Tx, eventId: string, ticketTypeId: string, orderRef: string, seats: string[], qty: number) {
    if (new Set(seats).size !== qty) throw new AppError('invalid', 'Choose one seat per ticket.');
    const taken = await tx
      .select({ id: holds.id })
      .from(holds)
      .where(and(eq(holds.eventId, eventId), eq(holds.kind, 'seat'), inArray(holds.refId, seats), sql`(${holds.status} = 'converted' and exists (select 1 from events.ticket_sales s where s.order_ref = ${holds.orderRef} and s.event_id = ${eventId} and s.status <> 'refunded') or ${holds.status} = 'active' and ${holds.expiresAt} > ${this.clock.now().toISOString()})`))
      .limit(1);
    if (taken.length) throw new AppError('conflict', 'One of those seats was just taken.');
    const { companyId, userId } = CompanyContext.require();
    await tx.insert(holds).values(seats.map((refId) => ({ companyId, createdBy: userId, token: orderRef, kind: 'seat' as const, refId, ticketTypeId, eventId, qty: 1, status: 'converted' as const, expiresAt: this.clock.now(), orderRef })));
  }

  async issue(tx: Tx, ev: EventRow, sale: Sale) {
    // A bundle, table or family ticket admits several people per unit sold.
    const n = sale.qty * (await admitsOf(tx, sale.ticketTypeId));
    return tx
      .insert(tickets)
      .values(
        Array.from({ length: n }, (_, k) => ({
          companyId: sale.companyId,
          createdBy: sale.createdBy,
          code: ticketCode(ev.name),
          saleId: sale.id,
          ticketTypeId: sale.ticketTypeId,
          eventId: ev.id,
          holder: k ? `${sale.buyerName} +${k}` : sale.buyerName,
        })),
      )
      .returning();
  }

  /** Unpaid sales for an online checkout: they count against capacity; tickets are issued on payment. */
  async reserveOnline(
    tx: Tx,
    ev: EventRow,
    lines: { ticketTypeId: string; qty: number; total: bigint }[],
    order: { buyer: { name: string; phone: string; email?: string }; method: Method; channel: 'online' | 'box-office' | 'agent'; note?: string },
  ) {
    const { companyId, userId } = CompanyContext.require();
    const { buyer } = order;
    const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { ...buyer, role: 'buyer' }, { onlyIfReachable: true });
    const sales: Sale[] = [];
    for (const l of lines) {
      const ref = await this.numbering.next(tx, companyId, 'ticket');
      const [sale] = await tx
        .insert(ticketSales)
        .values({ companyId, createdBy: userId, partyId, ref, eventId: ev.id, ticketTypeId: l.ticketTypeId, qty: l.qty, total: l.total, method: order.method, channel: order.channel, orderRef: sales[0]?.ref ?? ref, note: order.note, buyerName: buyer.name, buyerPhone: buyer.phone, buyerEmail: buyer.email, soldAt: this.clock.now(), status: 'pending' })
        .returning();
      sales.push(sale);
    }
    await this.logSale({ id: sales[0].id, ref: sales[0].ref }, `Online order for ${ev.name} waiting for payment`, 'create');
    return { id: sales[0].id, orderRef: sales[0].ref };
  }

  private async pendingOrder(tx: Tx, orderRef: string) {
    const [first] = await tx.select({ eventId: ticketSales.eventId }).from(ticketSales).where(eq(ticketSales.orderRef, orderRef)).limit(1);
    if (!first) throw new AppError('not-found', 'Order not found.');
    const ev = await this.repo.event(tx, { id: first.eventId }, true);
    return { ev, sales: await tx.select().from(ticketSales).where(eq(ticketSales.orderRef, orderRef)).orderBy(ticketSales.id).for('update') };
  }

  /** Payment arrived: books the money, issues and sends the tickets. `ok: false` means refund it. */
  async confirmOnline(tx: Tx, orderRef: string, pay: { method: Method; amount: bigint; reference?: string }) {
    const { ev, sales } = await this.pendingOrder(tx, orderRef);
    if (sales.every((x) => x.status === 'paid')) return { ok: true as const, ref: orderRef };
    if (ev.status === 'cancelled' || ev.status === 'closed' || sales.some((x) => x.status !== 'pending'))
      return { ok: false as const, ref: orderRef, reason: `Order ${orderRef} can no longer be issued.` };
    const total = sales.reduce((n, x) => n + x.total, 0n);
    if (total !== pay.amount) return { ok: false as const, ref: orderRef, reason: `Paid ${pay.amount} but ${orderRef} costs ${total} RWF.` };
    const codes: string[] = [];
    for (const sale of sales) {
      const accountId = sale.total ? await this.accountId(tx, pay.method) : null;
      const transactionId = accountId
        ? await this.move(tx, { method: pay.method, counterparty: sale.buyerName, reference: pay.reference, accountId, amount: sale.total, direction: 'in', ledgerCode: TICKETS, vat: true, memo: `Online tickets ${sale.ref} – ${ev.name}`, source: { type: 'ticket-sale', id: sale.id, ref: sale.ref } })
        : null;
      await tx.update(ticketSales).set({ status: 'paid', method: pay.method, reference: pay.reference, accountId, transactionId, version: sale.version + 1 }).where(eq(ticketSales.id, sale.id));
      codes.push(...(await this.issue(tx, ev, sale)).map((t) => t.code));
      await this.logSale(sale, `Online payment received for ${sale.ref}`);
    }
    await this.sendTickets(tx, ev, orderRef, codes, { sms: !!sales[0].buyerPhone, email: !!sales[0].buyerEmail });
    return { ok: true as const, ref: orderRef };
  }

  async expireOnline(tx: Tx, orderRef: string) {
    const { sales } = await this.pendingOrder(tx, orderRef);
    for (const sale of sales) if (sale.status === 'pending') await this.void(tx, sale);
  }

  order(orderRef: string) {
    return this.tx.withTx(async (tx) => {
      const sales = await tx.select().from(ticketSales).where(eq(ticketSales.orderRef, orderRef));
      if (!sales.length) throw new AppError('not-found', 'Order not found.');
      const ev = await this.repo.event(tx, { id: sales[0].eventId });
      const ids = sales.map((x) => x.id);
      const issued = await tx.select().from(tickets).where(inArray(tickets.saleId, ids));
      const types = await tx.select().from(ticketTypes).where(eq(ticketTypes.eventId, ev.id));
      const names = await this.repo.names(tx, [sales[0].sellerId]);
      const [company] = await tx.select({ name: companyProfile.name, tin: companyProfile.tin }).from(companyProfile);
      const total = sales.reduce((n, x) => n + x.total, 0n);
      // Per sale, so the receipt matches what was posted to VAT payable.
      const vat = sales.reduce((n, x) => n + splitVat(x.total).vat, 0n);
      return {
        orderRef,
        company: company ?? { name: '', tin: '' },
        event: eventView(ev),
        sale: clean(sales[0]),
        lines: sales.map((x) => ({
          sale: clean(x),
          ticketType: clean(types.find((t) => t.id === x.ticketTypeId)!),
          qty: x.qty,
          unitPrice: x.total / BigInt(x.qty),
          total: x.total,
          tickets: issued.filter((t) => t.saleId === x.id).map((t) => this.withQr(t)),
        })),
        total,
        vat,
        net: total - vat,
        seller: sales[0].sellerId ? names.get(sales[0].sellerId) : undefined,
      };
    });
  }

  private async shiftOf(tx: Tx, sellerId: string) {
    const day = this.clock.today();
    const mine = await tx
      .select()
      .from(ticketSales)
      .where(and(eq(ticketSales.sellerId, sellerId), eq(ticketSales.status, 'paid'), gte(ticketSales.soldAt, new Date(at(day, '00:00')))));
    const qty = (xs: Sale[]) => xs.reduce((n, x) => n + x.qty, 0);
    const total = (xs: Sale[]) => xs.reduce((n, x) => n + x.total, 0n);
    return {
      orders: new Set(mine.map((x) => x.orderRef)).size,
      tickets: qty(mine),
      total: total(mine),
      byMethod: [...new Set(mine.map((x) => x.method))].map((method) => {
        const xs = mine.filter((x) => x.method === method);
        return { method, count: qty(xs), amount: total(xs) };
      }),
    };
  }

  shift(user: SessionUser) {
    assertEvents(user, 'sell');
    return this.tx.withTx((tx) => this.shiftOf(tx, user.userId));
  }

  sellable(user: SessionUser) {
    assertEvents(user, 'sell');
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select()
        .from(events)
        .where(and(eq(events.status, 'on-sale'), isNull(events.deletedAt), gt(events.endsAt, this.clock.now())))
        .orderBy(events.startsAt);
      const snapshot = await this.repo.snapshot(
        tx,
        rows.map((e) => e.id),
      );
      const money = await tx.select({ id: accounts.id, slug: accounts.slug, name: accounts.name, kind: accounts.kind }).from(accounts);
      return {
        events: rows.map((e) => ({ event: eventView(e), summary: summary(e, snapshot), ticketTypes: snapshot.types.filter((t) => t.eventId === e.id) })),
        shift: await this.shiftOf(tx, user.userId),
        accounts: money.filter((a) => a.kind !== 'bank' || a.slug === 'bk-main'),
      };
    });
  }

  lookupBuyer(user: SessionUser, phone: string) {
    assertEvents(user, 'sell');
    const digits = phone.replace(/\D/g, '').slice(-9);
    if (digits.length < 9) return null;
    return this.tx.withTx(async (tx) => {
      const [past] = await tx
        .select({ name: sql<string | null>`(array_agg(${ticketSales.buyerName} order by ${ticketSales.soldAt} desc))[1]`, tickets: sql<number>`coalesce(sum(${ticketSales.qty}), 0)`.mapWith(Number) })
        .from(ticketSales)
        .where(and(sql`regexp_replace(${ticketSales.buyerPhone}, '\D', '', 'g') like ${`%${digits}`}`, sql`${ticketSales.status} <> 'refunded'`));
      return past?.name ? past : null;
    });
  }

  /** Locks the event first, then the sale: the same order every sales command uses. */
  private async lockSale(tx: Tx, saleId: string) {
    const [found] = await tx.select({ eventId: ticketSales.eventId }).from(ticketSales).where(eq(ticketSales.id, saleId));
    if (!found) return undefined;
    const ev = await this.repo.event(tx, { id: found.eventId }, true);
    const [sale] = await tx.select().from(ticketSales).where(eq(ticketSales.id, saleId)).for('update');
    return { ev, sale };
  }

  private async assertUnused(tx: Tx, saleId: string) {
    // Holds the door off until the refund commits.
    await tx.select({ id: tickets.id }).from(tickets).where(eq(tickets.saleId, saleId)).for('update');
    const [used] = await tx
      .select({ id: checkIns.id })
      .from(checkIns)
      .innerJoin(tickets, eq(tickets.id, checkIns.ticketId))
      .where(eq(tickets.saleId, saleId))
      .limit(1);
    if (used) throw new AppError('conflict', 'A ticket on this order was already used at the door.');
  }

  /** Set by the ticket life-cycle service: true when the money goes back through the payment provider. */
  refundViaProvider?: (tx: Tx, sale: Sale, reason: string) => Promise<boolean>;

  async postRefund(tx: Tx, sale: Sale, reason: string) {
    const sent = sale.total ? await this.refundViaProvider?.(tx, sale, reason) : false;
    if (sale.total && !sent)
      await this.move(tx, {
        accountId: await this.accountId(tx, sale.method, sale.accountId),
        amount: sale.total,
        direction: 'out',
        method: sale.method,
        counterparty: sale.buyerName,
        ledgerCode: RETURNS,
        vat: true,
        memo: `Ticket refund ${sale.ref}`,
        source: { type: 'ticket-refund', id: sale.id, ref: sale.ref },
      });
    await this.void(tx, sale);
    await this.logSale(sale, `Refunded ${sale.total} RWF`, 'update', reason);
  }

  private async void(tx: Tx, sale: Sale) {
    await tx
      .update(ticketSales)
      .set({ status: 'refunded', refundedAt: this.clock.now(), version: sale.version + 1 })
      .where(eq(ticketSales.id, sale.id));
    await tx.update(tickets).set({ status: 'refunded' }).where(eq(tickets.saleId, sale.id));
  }

  private submitRefund(tx: Tx, user: SessionUser, ev: EventRow, sale: Sale) {
    return this.approvals.submit(tx, {
      subjectType: 'refund',
      subjectId: sale.id,
      subjectRef: sale.ref,
      title: `Ticket refund – ${sale.buyerName} (${ev.name})`,
      amount: sale.total,
      departmentId: 'events',
      requesterId: user.userId,
    });
  }

  /** At or below the threshold it is paid back now; above it Finance decides. */
  refund(user: SessionUser, saleId: string, reason: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const found = await this.lockSale(tx, saleId);
      if (!found) throw new AppError('not-found', 'Sale not found.');
      const { ev, sale } = found;
      assertOpen(ev);
      if (sale.status !== 'paid') throw new AppError('conflict', 'Only paid orders can be refunded.');
      // A cancelled event refunds everyone, used tickets included.
      if (ev.status !== 'cancelled') await this.assertUnused(tx, sale.id);
      if (sale.total > BigInt(REFUND_THRESHOLD)) {
        const { route } = await this.submitRefund(tx, user, ev, sale);
        if (route.length) {
          await this.logSale(sale, `Requested refund of ${sale.total} RWF`, 'update', reason);
          return { status: 'pending-approval' as const };
        }
      }
      await this.postRefund(tx, sale, reason);
      return { status: 'refunded' as const };
    });
  }

  /* Approval callbacks. `refund` is shared with other modules: ignore ids that are not ticket sales. */
  async onApproved(tx: Tx, saleId: string) {
    const found = await this.lockSale(tx, saleId);
    if (!found || found.sale.status !== 'paid') return;
    assertOpen(found.ev);
    if (found.ev.status !== 'cancelled') await this.assertUnused(tx, saleId);
    await this.postRefund(tx, found.sale, 'Refund approved');
  }

  async onRejected() {
    // The sale simply stays paid.
  }

  /** Cancels the event and its tickets, and starts one refund per paid order. */
  cancel(user: SessionUser, slug: string, reason: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      if (ev.status === 'closed' || ev.status === 'cancelled') throw new AppError('conflict', 'This event is already closed or cancelled.');
      await tx
        .update(events)
        .set({ status: 'cancelled', version: ev.version + 1 })
        .where(eq(events.id, ev.id));
      await tx
        .update(tickets)
        .set({ status: 'cancelled' })
        .where(and(eq(tickets.eventId, ev.id), eq(tickets.status, 'valid')));
      const sales = await tx.select().from(ticketSales).where(eq(ticketSales.eventId, ev.id)).orderBy(ticketSales.id);
      let approvals = 0;
      let refunded = 0;
      let amount = 0n;
      for (const sale of sales) {
        // Unpaid corporate orders are voided: nothing to pay back.
        if (sale.status === 'pending') await this.void(tx, sale);
        if (sale.status !== 'paid' || !sale.total) continue;
        amount += sale.total;
        const { route } = await this.submitRefund(tx, user, ev, sale);
        if (route.length) approvals++;
        else {
          await this.postRefund(tx, sale, reason);
          refunded++;
        }
      }
      await this.audit.record({
        action: 'update',
        entity: 'event',
        entityId: ev.id,
        entityRef: ev.name,
        module: 'events',
        reason,
        summary: `Cancelled ${ev.name}; ${amount} RWF to refund`,
        diff: { status: [ev.status, 'cancelled'] },
      });
      return { approvals, refunded, amount };
    });
  }

  markPaid(user: SessionUser, saleId: string, reference: string, accountId?: string, method: Method = 'bank') {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const found = await this.lockSale(tx, saleId);
      if (!found) throw new AppError('not-found', 'Sale not found.');
      const { ev, sale } = found;
      assertOpen(ev);
      if (sale.status !== 'pending') throw new AppError('conflict', "This order isn't waiting for payment.");
      const account = await this.accountId(tx, method, accountId);
      const [row] = await tx
        .update(ticketSales)
        .set({ status: 'paid', reference, accountId: account, version: sale.version + 1 })
        .where(eq(ticketSales.id, sale.id))
        .returning();
      if (sale.total) {
        const transactionId = await this.move(tx, {
          method,
          counterparty: sale.buyerName,
          reference,
          accountId: account,
          amount: sale.total,
          direction: 'in',
          ledgerCode: TICKETS,
          vat: true,
          memo: `Corporate tickets ${sale.ref}`,
          source: { type: 'ticket-sale', id: sale.id, ref: sale.ref },
        });
        await tx.update(ticketSales).set({ transactionId }).where(eq(ticketSales.id, sale.id));
        row.transactionId = transactionId;
      }
      await this.logSale(sale, `Payment received for ${sale.ref}`);
      // Online orders paid by hand have no tickets yet.
      if (!(await this.codes(tx, [sale.id])).length) await this.issue(tx, ev, sale);
      if (sale.buyerEmail) await this.sendTickets(tx, ev, sale.orderRef ?? sale.ref, await this.codes(tx, [sale.id]), { sms: false, email: true });
      return clean(row);
    });
  }

  markIncomeReceived(user: SessionUser, slug: string, incomeId: string, accountId?: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      assertOpen(ev);
      const lines = otherIncomeOf(ev);
      const line = lines.find((o) => o.id === incomeId);
      if (!line) throw new AppError('not-found', 'Income line not found.');
      if (line.received) throw new AppError('conflict', 'This income was already received.');
      const amount = BigInt(line.amount);
      if (amount)
        await this.move(tx, {
          accountId: await this.accountId(tx, 'bank', accountId),
          amount,
          direction: 'in',
          ledgerCode: OTHER_INCOME,
          memo: `${line.label} – ${ev.name}`,
          source: { type: 'event-income', id: line.id, ref: ev.ref ?? undefined },
        });
      const received = { ...line, received: true };
      await tx
        .update(events)
        .set({ otherIncome: lines.map((o) => (o.id === incomeId ? received : o)), version: ev.version + 1 })
        .where(eq(events.id, ev.id));
      await this.audit.record({ action: 'update', entity: 'event', entityId: ev.id, entityRef: ev.name, module: 'events', summary: `Received ${line.label} (${amount} RWF)` });
      return received;
    });
  }

  message(user: SessionUser, slug: string, message: string, channel: 'sms' | 'email') {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const recipients = (await (channel === 'sms' ? this.phones(tx, ev.id) : this.emails(tx, ev.id))).length;
      if (channel === 'sms') await this.outbox.enqueue(tx, { type: 'events.holder-sms', payload: { eventId: ev.id, message } });
      else await this.outbox.enqueue(tx, { type: 'events.holder-email', payload: { eventId: ev.id, subject: `Update: ${ev.name}`, message } });
      await this.audit.record({ action: 'update', entity: 'event', entityId: ev.id, entityRef: ev.name, module: 'events', summary: `Sent ${channel === 'sms' ? 'SMS' : 'email'} update to ${recipients} ticket holders` });
      return { recipients };
    });
  }
}
