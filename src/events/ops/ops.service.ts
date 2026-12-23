import { randomBytes } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, desc, eq, gte, inArray, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { CommsService } from '../../comms/comms.service.js';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { eventRecords } from '../../database/schema/events-v2.js';
import { events, ticketSales, ticketTypes, tickets } from '../../database/schema/events.js';
import { paymentIntents } from '../../database/schema/payments.js';
import { at, kigaliDate } from '../../domain/dates.js';
import { InvoicesService } from '../../finance/invoices/invoices.service.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import { accountFor } from '../../finance/finance.shared.js';
import { linkParty, type PartyRole } from '../../parties/link.js';
import { AccountContext, partyScope } from '../../parties/account/account.context.js';
import { PaymentsService } from '../../payments/payments.service.js';
import { PaymentPurposeRegistry, type Booking, type Intent } from '../../payments/purpose.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { NumberingService } from '../../shared/numbering/numbering.service.js';
import { DomainEventHandlers } from '../../shared/outbox/events.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { TemplatesService } from '../../templates/templates.service.js';
import { SignaturesService } from '../../templates/signatures.service.js';
import { syncWorkItem } from '../../work/work-sync.js';
import { BoxOfficeService } from '../box-office.service.js';
import { assertEvents, assertOpen } from '../context.js';
import { EventsRepository, clean, type EventRow } from '../events.repository.js';
import { splitVat, summary } from '../events.rules.js';
import { KINDS, SYSTEM_KINDS, type ActionInput, type KindName, type recordBody, type patchBody } from './kinds.js';
import { availableOf, priceNow } from './policy.js';
import { agentSale, breakEven, nps, settlement, withholding, type Deal } from './rules.js';

declare module '../../shared/outbox/events.js' {
  interface DomainEventMap {
    'events.closed': { eventId: string };
  }
}

export type Rec = typeof eventRecords.$inferSelect;
const ROLE_OF: Partial<Record<KindName, PartyRole>> = { artist: 'artist', partner: 'promoter', sponsor: 'sponsor', vendor: 'vendor', agent: 'agent', shift: 'contractor' };
export const newCode = () => randomBytes(9).toString('base64url');
const who = () => {
  const { companyId, userId } = CompanyContext.require();
  return { companyId, createdBy: userId };
};

/** Records of every kind, and the commands that move them. */
@Injectable()
export class OpsService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly repo: EventsRepository,
    private readonly box: BoxOfficeService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly comms: CommsService,
    private readonly invoices: InvoicesService,
    private readonly payments: PaymentsService,
    private readonly purposes: PaymentPurposeRegistry,
    private readonly templates: TemplatesService,
    private readonly signatures: SignaturesService,
    private readonly handlers: DomainEventHandlers,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    this.handlers.on('events.closed', 'partner-settlements', ({ eventId }) => this.settleAll(eventId));
    this.purposes.register({
      purposes: ['event-payout'],
      authorize: (user) => assertCan(user, 'transactions', 'create'),
      describe: async (tx, subject, wanted) => {
        const rec = await this.get(tx, subject.id!);
        const amount = wanted.amount ?? rec.amount;
        return { amount: rec.kind === 'artist' ? withholding(amount).net : amount, direction: 'out', partyId: rec.partyId, phone: wanted.phone, name: rec.title, label: `${rec.kind}: ${rec.title}` };
      },
      apply: (tx, intent, _actor, b) => this.bookPayout(tx, intent, b),
    });
  }

  private link(path: string) {
    return `${this.config.get('SITE_ORIGIN', { infer: true })}${path}`;
  }

  private log(rec: Pick<Rec, 'id' | 'title' | 'kind'>, summaryText: string, action: 'create' | 'update' = 'update') {
    return this.audit.record({ action, entity: 'event-record', entityId: rec.id, entityRef: rec.title, summary: `${summaryText} (${rec.kind})`, module: 'events' });
  }

  async get(tx: Tx, id: string, lock = false): Promise<Rec> {
    const q = tx.select().from(eventRecords).where(eq(eventRecords.id, id));
    const [row] = await (lock ? q.for('update') : q);
    if (!row) throw new AppError('not-found', 'Record not found.');
    return row;
  }

  async set(tx: Tx, rec: Rec, values: Partial<typeof eventRecords.$inferInsert>): Promise<Rec> {
    const [row] = await tx.update(eventRecords).set({ ...values, version: rec.version + 1 }).where(eq(eventRecords.id, rec.id)).returning();
    return row!;
  }

  async insert(tx: Tx, values: Omit<typeof eventRecords.$inferInsert, 'companyId'>): Promise<Rec> {
    const [row] = await tx.insert(eventRecords).values({ ...who(), ...values }).returning();
    await this.log(row!, `Added ${row!.title}`, 'create');
    return row!;
  }

  list(kind: KindName, slug: string | undefined) {
    return this.tx.withTx(async (tx) => {
      const eventId = slug ? (await this.repo.event(tx, { slug })).id : undefined;
      const rows = await tx
        .select()
        .from(eventRecords)
        .where(and(eq(eventRecords.kind, kind), eventId ? eq(eventRecords.eventId, eventId) : undefined, ne(eventRecords.status, 'archived')))
        .orderBy(asc(eventRecords.startsAt), desc(eventRecords.createdAt))
        // shortcut: capped, not paged; page when one event has more than 1000 of a kind.
        .limit(1000);
      const steps = Object.entries(KINDS[kind].actions ?? {});
      return { items: rows.map((r) => ({ ...clean(r), actions: steps.filter(([, s]) => s.from.includes(r.status)).map(([name]) => name) })) };
    });
  }

  private parse(kind: KindName, data: unknown) {
    const out = KINDS[kind].data.safeParse(data);
    if (!out.success) throw new AppError('invalid', out.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return out.data;
  }

  create(user: SessionUser, input: z.output<typeof recordBody>) {
    assertEvents(user, 'create');
    if (SYSTEM_KINDS.includes(input.kind)) throw new AppError('invalid', 'These are created by the system.');
    const kind = KINDS[input.kind];
    const data = this.parse(input.kind, input.data);
    return this.tx.withTx(async (tx) => {
      const ev = input.event ? await this.repo.event(tx, { slug: input.event }, true) : undefined;
      if (ev) assertOpen(ev);
      if (!ev && !kind.global) throw new AppError('invalid', 'Say which event this is for.');
      const role = ROLE_OF[input.kind];
      let partyId = input.party && role ? await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { ...input.party, role }) : null;
      // Deliverables and booths belong to the sponsor or vendor they are for, so it shows in their account.
      const parentId = (data.parentId ?? data.vendorId) as string | undefined;
      if (parentId) partyId = (await this.get(tx, parentId)).partyId;
      if (['artist', 'partner', 'sponsor', 'vendor', 'agent'].includes(input.kind) && !partyId) throw new AppError('invalid', 'Name the person or company.');
      if (input.kind === 'policy' || input.kind === 'type-meta') {
        // One policy per event, one bundle setting per ticket type: saving again replaces it.
        await tx
          .update(eventRecords)
          .set({ status: 'archived' })
          .where(and(eq(eventRecords.eventId, ev!.id), eq(eventRecords.kind, input.kind), input.kind === 'type-meta' ? sql`${eventRecords.data}->>'ticketTypeId' = ${String(data.ticketTypeId)}` : undefined));
      }
      if (input.kind === 'guest') Object.assign(data, { requestedBy: user.userId });
      const rec = await this.insert(tx, {
        eventId: ev?.id ?? null,
        kind: input.kind,
        title: input.title,
        status: kind.status,
        partyId,
        amount: BigInt(input.amount ?? 0),
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        code: input.kind === 'guest' || input.kind === 'pass' ? `${input.kind === 'pass' ? 'PASS' : 'GST'}-${randomBytes(6).toString('hex').toUpperCase()}` : null,
        data,
      });
      await this.mirrorCue(tx, rec);
      return clean(rec);
    });
  }

  update(user: SessionUser, id: string, input: z.output<typeof patchBody>, ifMatch?: number) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const rec = await this.get(tx, id, true);
      if (ifMatch !== undefined && rec.version !== ifMatch) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
      if (SYSTEM_KINDS.includes(rec.kind as KindName)) throw new AppError('conflict', 'This record changes only through its actions.');
      const data = input.data && Object.keys(input.data).length ? this.parse(rec.kind as KindName, { ...rec.data, ...input.data }) : undefined;
      // Money terms are frozen once the other side has signed.
      if (['artist', 'partner'].includes(rec.kind) && ['signed', 'performed', 'paid'].includes(rec.status) && (input.amount || data)) throw new AppError('conflict', 'The terms are signed. Archive this and make a new offer.');
      const next = await this.set(tx, rec, {
        title: input.title,
        amount: input.amount === undefined ? undefined : BigInt(input.amount),
        startsAt: input.startsAt,
        endsAt: input.endsAt,
        data: data && { ...rec.data, ...data },
      });
      await this.mirrorCue(tx, next);
      await this.log(next, 'Edited');
      return clean(next);
    });
  }

  /** Run-of-show lines show up in people's work lists. */
  private async mirrorCue(tx: Tx, rec: Rec) {
    if (rec.kind !== 'cue') return;
    await syncWorkItem(tx, {
      ...who(),
      type: 'run-of-show',
      entityType: 'run-of-show',
      entityId: rec.id,
      title: rec.title,
      departmentId: 'events',
      dueAt: rec.startsAt,
      status: rec.status === 'done' ? 'done' : rec.status === 'running' ? 'in-progress' : rec.status === 'archived' ? 'cancelled' : 'open',
    });
  }

  async act(user: SessionUser, id: string, action: string, input: ActionInput) {
    // Paying is finance's job: the payment purpose checks `transactions`, not the events permission.
    if (action === 'pay' || action === 'pay-deposit') return this.pay(user, id, action, input);
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const rec = await this.get(tx, id, true);
      const step = KINDS[rec.kind as KindName]?.actions?.[action];
      if (!step) throw new AppError('invalid', 'That action does not apply here.');
      if (!step.from.includes(rec.status)) throw new AppError('conflict', `This ${rec.kind} is ${rec.status}.`);
      const ev = rec.eventId ? await this.repo.event(tx, { id: rec.eventId }, true) : undefined;
      let next = await this.set(tx, rec, { status: step.to });
      const d = rec.data as Record<string, string & number>;
      switch (`${rec.kind}.${action}`) {
        case 'series.add-event': {
          // `name` carries the slug of the event joining the series.
          const added = await this.repo.event(tx, { slug: input.name ?? '' });
          next = await this.set(tx, next, { data: { ...next.data, eventIds: [...new Set([...(next.data.eventIds as string[]), added.id])] } });
          break;
        }
        case 'guest.approve':
          await this.checkAllowance(tx, next);
          break;
        case 'guest.invite': {
          const link = this.link(`/tickets/respond/${rec.code}`);
          await this.comms.send('event.changed', { phone: d.phone, email: d.email }, { event: ev!.name, body: `${rec.title}, you are invited. Reply here: ${link}` }, { type: 'event', id: ev!.id });
          break;
        }
        case 'artist.offer':
        case 'partner.offer':
          next = await this.offer(user, tx, next, ev!);
          break;
        case 'partner.settle':
          await this.draftSettlement(tx, next, ev!);
          break;
        case 'sponsor.invoice':
        case 'vendor.invoice':
          next = await this.invoiceFor(tx, next, ev!);
          break;
        case 'agent.top-up':
          next = await this.float(tx, next, BigInt(input.amount ?? 0), input.method ?? 'cash', 'in');
          break;
        case 'agent.settle':
          next = await this.float(tx, next, BigInt(input.amount ?? (d.float as string)), input.method ?? 'cash', 'out');
          break;
        case 'allocation.sell':
          await this.sellFromAllocation(tx, next, ev!, input);
          break;
        case 'cashup.sign-off':
          await this.signOff(user, tx, next);
          break;
      }
      await this.mirrorCue(tx, next);
      await this.log(next, `${action} ${rec.title}`);
      return clean(await this.get(tx, id));
    });
  }

  /* ---------------------------------------------------------------- the partner's own account */

  private mine(tx: Tx, kinds: KindName[]) {
    return tx
      .select({ record: eventRecords, eventName: events.name })
      .from(eventRecords)
      .innerJoin(events, eq(events.id, eventRecords.eventId))
      .where(and(partyScope(eventRecords.partyId), inArray(eventRecords.kind, kinds), ne(eventRecords.status, 'archived'), ne(eventRecords.status, 'draft')))
      .orderBy(desc(eventRecords.createdAt))
      .limit(200);
  }

  partnerList(section: 'contracts' | 'settlements' | 'deliverables') {
    const kinds: KindName[] = section === 'contracts' ? ['artist', 'partner'] : section === 'settlements' ? ['settlement'] : ['deliverable'];
    return this.tx.withTx(async (tx) => ({
      nextCursor: null,
      items: (await this.mine(tx, kinds)).map(({ record: r, eventName }) => ({
        id: r.id,
        eventName,
        title: r.title,
        role: r.kind === 'artist' ? (r.data.role as string) : r.kind === 'partner' ? 'Promoter' : r.kind,
        fee: r.kind === 'partner' ? BigInt((r.data.flat as string | undefined) ?? 0) : r.amount,
        amount: r.amount,
        date: r.createdAt,
        dueDate: r.endsAt,
        status: r.status,
        actions: Object.entries(KINDS[r.kind as KindName].actions ?? {}).filter(([, x]) => x.from.includes(r.status)).map(([verb]) => verb),
      })),
    }));
  }

  partnerAct(id: string, verb: 'sign' | 'decline' | 'approve' | 'query' | 'complete', input: { name?: string; reason?: string; note?: string }) {
    const partyId = AccountContext.require().partyId;
    return this.tx.withTx(async (tx) => {
      const rec = await this.get(tx, id, true);
      if (rec.partyId !== partyId) throw new AppError('not-found', 'Record not found.');
      const step = KINDS[rec.kind as KindName].actions?.[verb];
      if (!step || !['sign', 'decline', 'approve', 'query', 'complete'].includes(verb)) throw new AppError('invalid', 'That action does not apply here.');
      if (!step.from.includes(rec.status)) throw new AppError('conflict', `This is ${rec.status}.`);
      if (verb === 'sign' && !input.name) throw new AppError('invalid', 'Type your full name to sign.');
      if (verb === 'query' && !input.reason) throw new AppError('invalid', 'Say what is wrong.');
      const data = verb === 'sign' ? { signedName: input.name, signedAt: this.clock.now().toISOString() } : verb === 'query' ? { query: input.reason } : verb === 'complete' ? { note: input.note } : {};
      await this.set(tx, rec, { status: step.to, data: { ...rec.data, ...data } });
      await this.log(rec, `${verb} from the partner account`);
      return { status: step.to };
    });
  }

  /* ---------------------------------------------------------------- guests */

  private async checkAllowance(tx: Tx, guest: Rec) {
    const d = guest.data as { requestedBy: string; plusOnes: number };
    const rows = await tx.select().from(eventRecords).where(and(eq(eventRecords.eventId, guest.eventId!), inArray(eventRecords.kind, ['allowance', 'guest'])));
    const allowed = rows.filter((r) => r.kind === 'allowance' && r.status !== 'archived' && r.data.userId === d.requestedBy).reduce((n, r) => n + Number(r.data.qty), 0);
    const used = rows
      .filter((r) => r.kind === 'guest' && r.data.requestedBy === d.requestedBy && ['approved', 'invited', 'accepted'].includes(r.status))
      .reduce((n, r) => n + 1 + Number(r.data.plusOnes ?? 0), 0);
    // `used` already counts this guest: its status was moved first.
    if (used > allowed) throw new AppError('conflict', allowed ? `That is over the complimentary allowance of ${allowed}.` : 'The person who asked has no complimentary allowance for this event.');
  }

  /* ---------------------------------------------------------------- artists, partners */

  private async offer(user: SessionUser, tx: Tx, rec: Rec, ev: EventRow) {
    const templateId = rec.data.templateId as string | undefined;
    if (templateId) {
      const doc = await this.templates.render(templateId, { data: { name: rec.title, event: ev.name, date: kigaliDate(ev.startsAt), venue: ev.venue, fee: String(rec.amount) }, link: { entityType: 'event', entityId: ev.id } });
      await this.signatures.request(user, { documentId: doc.id, signers: [{ partyId: rec.partyId!, name: rec.title }] });
    }
    await this.comms.send('event.changed', { partyId: rec.partyId! }, { event: ev.name, body: `You have an offer. Review and sign it in your account: ${this.link('/account/partner/contracts')}` }, { type: 'event', id: ev.id });
    return rec;
  }

  private async money(tx: Tx, ev: EventRow) {
    const sm = summary(ev, await this.repo.snapshot(tx, [ev.id]));
    const records = await tx.select().from(eventRecords).where(and(eq(eventRecords.eventId, ev.id), ne(eventRecords.status, 'archived')));
    const sum = (kinds: string[], status?: string[]) => records.filter((r) => kinds.includes(r.kind) && (!status || status.includes(r.status))).reduce((n, r) => n + r.amount, 0n);
    // Bills carry supplier costs; artist fees and casual pay live on their records.
    const costs = sm.cost + sum(['artist'], ['signed', 'performed', 'paid']) + sum(['shift'], ['paid']);
    return { sm, records, tickets: sm.revenue, other: sm.otherIncome + sum(['sponsor', 'vendor']), costs };
  }

  private async draftSettlement(tx: Tx, partner: Rec, ev: EventRow) {
    const m = await this.money(tx, ev);
    const d = partner.data as { basis: Deal['basis']; sharePercent: number; flat: string };
    const s = settlement({ basis: d.basis, shareBps: Math.round(d.sharePercent * 100), flat: BigInt(d.flat) }, m);
    const lines = [
      { label: 'Ticket sales', amount: String(s.tickets) },
      { label: 'Sponsors, vendors and other income', amount: String(s.other) },
      { label: 'Costs', amount: String(s.costs) },
      { label: `Shared ${d.basis}`, amount: String(s.base) },
      { label: `Share at ${d.sharePercent}%`, amount: String(s.share) },
      { label: 'Flat fee', amount: String(s.flat) },
    ];
    const [existing] = await tx.select().from(eventRecords).where(and(eq(eventRecords.kind, 'settlement'), eq(eventRecords.eventId, ev.id), eq(eventRecords.partyId, partner.partyId!), ne(eventRecords.status, 'archived')));
    if (existing && !['awaiting-approval', 'queried'].includes(existing.status)) return;
    const values = { amount: s.total, data: { lines, partnerId: partner.id }, status: 'awaiting-approval' };
    if (existing) await this.set(tx, existing, values);
    else await this.insert(tx, { eventId: ev.id, kind: 'settlement', title: `${partner.title} – ${ev.name}`, partyId: partner.partyId, ...values });
  }

  /** On event close: one statement per signed partner, sent to them for approval. */
  async settleAll(eventId: string) {
    await this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { id: eventId });
      const partners = await tx.select().from(eventRecords).where(and(eq(eventRecords.eventId, eventId), eq(eventRecords.kind, 'partner'), eq(eventRecords.status, 'signed')));
      for (const p of partners) {
        await this.draftSettlement(tx, p, ev);
        await this.comms.send('event.changed', { partyId: p.partyId! }, { event: ev.name, body: `Your settlement statement is ready: ${this.link('/account/partner/settlements')}` }, { type: 'event', id: ev.id });
      }
    });
  }

  /* ---------------------------------------------------------------- sponsors and vendors */

  private async invoiceFor(tx: Tx, rec: Rec, ev: EventRow) {
    if (rec.amount <= 0n) throw new AppError('invalid', 'Set the amount first.');
    const d = rec.data as { package?: string; customerEmail?: string };
    const today = this.clock.today();
    const invoice = await this.invoices.createDraft(tx, {
      departmentId: 'events',
      customer: { name: rec.title, email: d.customerEmail },
      lines: [{ description: `${d.package} – ${ev.name}`, quantity: 1, unitPrice: rec.amount, vat: 'standard' }],
      issueDate: today,
      dueDate: kigaliDate(ev.startsAt) > today ? kigaliDate(ev.startsAt) : today,
    } as Parameters<InvoicesService['createDraft']>[1]);
    return this.set(tx, rec, { data: { ...rec.data, invoiceRef: invoice.ref } });
  }

  /** Turns the old one-line sponsorship / vendor income into records, once. */
  migrateIncome(user: SessionUser, slug: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      const lines = (ev.otherIncome ?? []) as { kind: string; label: string; amount: string; count: number; received: boolean }[];
      for (const line of lines) {
        const kind = line.kind === 'sponsorship' ? 'sponsor' : 'vendor';
        const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: line.label, kind: 'company', role: kind });
        await this.insert(tx, { eventId: ev.id, kind, title: line.label, status: line.received ? 'invoiced' : 'active', partyId, amount: BigInt(line.amount), data: { package: `${line.count} × ${line.kind}`, received: line.received } });
      }
      await tx.update(events).set({ otherIncome: [] }).where(eq(events.id, ev.id));
      return { moved: lines.length };
    });
  }

  /* ---------------------------------------------------------------- money out */

  private async pay(user: SessionUser, id: string, action: string, input: ActionInput) {
    const prepared = await this.tx.withTx(async (tx) => {
      const rec = await this.get(tx, id, true);
      const step = KINDS[rec.kind as KindName]?.actions?.[action];
      if (!step?.from.includes(rec.status)) throw new AppError('conflict', `This ${rec.kind} is ${rec.status}.`);
      let amount = action === 'pay-deposit' ? BigInt(rec.data.deposit as string) : rec.amount;
      if (rec.kind === 'artist') {
        // The fee paid on completion is what the deposit has not covered.
        const paid = BigInt((rec.data.paidGross as string | undefined) ?? 0);
        if (action === 'pay') amount = rec.amount - paid;
        else if (paid > 0n) throw new AppError('conflict', 'The deposit was already paid.');
      }
      if (amount <= 0n) throw new AppError('invalid', 'There is nothing to pay.');
      return { rec, amount, step };
    });
    const intent = await this.payments.createIntent(user, { purpose: 'event-payout', subject: { type: 'event-record', id }, amount: prepared.amount, method: input.method ?? 'momo', phone: input.phone, accountId: input.accountId, metadata: { note: `${action}:${prepared.amount}` } as never });
    // Bank and cash have no provider: finance records them on the payment with the real reference.
    if (input.method !== 'bank' && input.method !== 'cash') await this.payments.start(intent.id);
    return { paymentId: intent.id };
  }

  private async bookPayout(tx: Tx, intent: Intent, b: Booking) {
    const rec = await this.get(tx, intent.subjectId!, true);
    const gross = BigInt(((intent.metadata as { note?: string }).note ?? `pay:${intent.amount}`).split(':')[1]!);
    const source = { type: 'event-record', id: rec.id };
    const date = this.clock.today();
    const code = rec.kind === 'settlement' ? LEDGER.payouts : LEDGER.eventCosts;
    await this.ledger.moveMoney(tx, { accountId: b.accountId, amount: intent.amount, direction: 'out', ledgerCode: code, date, departmentId: 'events', memo: `${rec.title} (${rec.kind})`, source, counterparty: rec.title, reference: b.reference, method: b.method });
    const wht = gross - intent.amount;
    if (wht > 0n)
      await this.ledger.post(tx, { date, memo: `Withholding · ${rec.title}`, source, lines: [{ account: code, debit: wht, departmentId: 'events' }, { account: LEDGER.wht, credit: wht, departmentId: 'events', partyId: rec.partyId }] });
    const paidGross = BigInt((rec.data.paidGross as string | undefined) ?? 0) + gross;
    const done = rec.kind === 'artist' ? paidGross >= rec.amount : true;
    await this.set(tx, rec, { status: done ? 'paid' : rec.status, data: { ...rec.data, paidGross: String(paidGross), paidWht: String(BigInt((rec.data.paidWht as string | undefined) ?? 0) + wht) } });
  }

  /* ---------------------------------------------------------------- agents */

  private async float(tx: Tx, agent: Rec, amount: bigint, method: 'momo' | 'airtel' | 'cash' | 'bank', direction: 'in' | 'out') {
    if (amount <= 0n) throw new AppError('invalid', 'Enter an amount.');
    const float = BigInt(agent.data.float as string);
    if (direction === 'out' && amount > float) throw new AppError('invalid', 'That is more than the agent has on float.');
    await this.ledger.moveMoney(tx, { accountId: await accountFor(tx, method), amount, direction, ledgerCode: LEDGER.buyerFunds, date: this.clock.today(), departmentId: 'events', memo: `Agent float · ${agent.title}`, source: { type: 'agent-float', id: agent.id }, counterparty: agent.title, method });
    return this.set(tx, agent, { data: { ...agent.data, float: String(direction === 'in' ? float + amount : float - amount) } });
  }

  private async sellFromAllocation(tx: Tx, allocation: Rec, ev: EventRow, input: ActionInput) {
    const d = allocation.data as { agentId: string; ticketTypeId: string; qty: number; sold: number };
    const qty = input.qty ?? 1;
    if (ev.status !== 'on-sale') throw new AppError('conflict', `${ev.name} isn't on sale.`);
    if (!input.phone || !input.buyerName) throw new AppError('invalid', "Give the buyer's name and phone.");
    if (d.sold + qty > d.qty) throw new AppError('conflict', `Only ${d.qty - d.sold} left in this allocation.`);
    const agent = await this.get(tx, d.agentId, true);
    if (agent.status !== 'active') throw new AppError('conflict', 'This agent is suspended.');
    const [type] = await tx.select().from(ticketTypes).where(eq(ticketTypes.id, d.ticketTypeId));
    // shortcut: allocations do not reserve capacity; the sale checks what is left right now.
    if (qty > (await availableOf(tx, type!, this.clock.now()))) throw new AppError('conflict', `${type!.name} is sold out.`);
    const price = BigInt(qty) * (await priceNow(tx, type!, qty, this.clock.today()));
    const { commission, fromFloat } = agentSale(price, Math.round(Number(agent.data.commissionPercent) * 100));
    const float = BigInt(agent.data.float as string);
    if (fromFloat > float) throw new AppError('conflict', 'Not enough float. Top up first.');
    const order = await this.box.reserveOnline(tx, ev, [{ ticketTypeId: type!.id, qty, total: price }], { buyer: { name: input.buyerName, phone: input.phone }, method: 'cash', channel: 'agent', note: `Agent: ${agent.title}` });
    const [sale] = await tx.update(ticketSales).set({ status: 'paid' }).where(eq(ticketSales.id, order.id)).returning();
    const { net, vat } = splitVat(price);
    await this.ledger.post(tx, {
      date: this.clock.today(),
      memo: `Agent sale ${sale!.ref} · ${agent.title}`,
      source: { type: 'ticket-sale', id: sale!.id, ref: sale!.ref },
      lines: [
        { account: LEDGER.buyerFunds, debit: fromFloat, departmentId: 'events' },
        { account: LEDGER.marketing, debit: commission, departmentId: 'events' },
        { account: LEDGER.tickets, credit: net, departmentId: 'events' },
        { account: LEDGER.vat, credit: vat, departmentId: 'events' },
      ],
    });
    const issued = await this.box.issue(tx, ev, sale!);
    await this.box.sendTickets(tx, ev, order.orderRef, issued.map((t) => t.code), { sms: true, email: false });
    await this.set(tx, agent, { data: { ...agent.data, float: String(float - fromFloat) } });
    await this.set(tx, allocation, { data: { ...d, sold: d.sold + qty } });
  }

  /* ---------------------------------------------------------------- box-office cash-up */

  private async expectedCash(tx: Tx, userId: string) {
    const [{ total }] = await tx
      .select({ total: sql<string>`coalesce(sum(${ticketSales.total}), 0)` })
      .from(ticketSales)
      .where(and(eq(ticketSales.sellerId, userId), eq(ticketSales.method, 'cash'), eq(ticketSales.status, 'paid'), gte(ticketSales.soldAt, new Date(at(this.clock.today(), '00:00')))));
    return BigInt(total);
  }

  cashup(user: SessionUser, slug: string, counted: bigint, note?: string) {
    assertEvents(user, 'sell');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const day = this.clock.today();
      const [done] = await tx
        .select({ id: eventRecords.id })
        .from(eventRecords)
        .where(and(eq(eventRecords.kind, 'cashup'), sql`${eventRecords.data}->>'userId' = ${user.userId}`, sql`${eventRecords.data}->>'day' = ${day}`));
      if (done) throw new AppError('conflict', 'You already cashed up today.');
      const expected = await this.expectedCash(tx, user.userId);
      const rec = await this.insert(tx, {
        eventId: ev.id,
        kind: 'cashup',
        title: `Cash-up ${day}`,
        status: 'submitted',
        amount: counted,
        data: { userId: user.userId, day, expected: String(expected), counted: String(counted), variance: String(counted - expected), note },
      });
      return clean(rec);
    });
  }

  private async signOff(user: SessionUser, tx: Tx, rec: Rec) {
    if (rec.data.userId === user.userId) throw new AppError('forbidden', "You can't sign off your own cash-up.");
    const variance = BigInt(rec.data.variance as string);
    if (!variance) return;
    await this.ledger.moveMoney(tx, {
      accountId: await accountFor(tx, 'cash'),
      amount: variance < 0n ? -variance : variance,
      direction: variance < 0n ? 'out' : 'in',
      ledgerCode: variance < 0n ? LEDGER.bankCharges : LEDGER.otherIncome,
      date: this.clock.today(),
      departmentId: 'events',
      memo: `Cash ${variance < 0n ? 'short' : 'over'} · ${rec.title}`,
      source: { type: 'cashup', id: rec.id },
      allowOverdraft: true,
    });
  }

  /* ---------------------------------------------------------------- messages to many */

  /** After a postponement: every paid order gets a keep-or-refund link. */
  offerChoice(user: SessionUser, slug: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      if (ev.status !== 'postponed' && !ev.postponedFrom) throw new AppError('conflict', 'Only a postponed event offers this.');
      return this.perOrder(tx, ev, 'choice', 'asked', (code) => `New date ${kigaliDate(ev.startsAt)}. Keep your tickets or get your money back: ${this.link(`/tickets/respond/${code}`)}`);
    });
  }

  sendSurvey(user: SessionUser, slug: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      if (ev.endsAt > this.clock.now()) throw new AppError('conflict', 'Send the survey after the event.');
      return this.perOrder(tx, ev, 'survey', 'sent', (code) => `Thank you for coming. How was it? ${this.link(`/tickets/respond/${code}`)}`);
    });
  }

  private async perOrder(tx: Tx, ev: EventRow, kind: 'choice' | 'survey', status: string, body: (code: string) => string) {
    const sales = await tx.select().from(ticketSales).where(and(eq(ticketSales.eventId, ev.id), eq(ticketSales.status, 'paid')));
    const done = new Set((await tx.select({ data: eventRecords.data }).from(eventRecords).where(and(eq(eventRecords.eventId, ev.id), eq(eventRecords.kind, kind)))).map((r) => r.data.orderRef));
    let sent = 0;
    for (const sale of sales) {
      const orderRef = sale.orderRef ?? sale.ref;
      if (done.has(orderRef) || (!sale.buyerPhone && !sale.buyerEmail)) continue;
      done.add(orderRef);
      const code = newCode();
      await this.insert(tx, { eventId: ev.id, kind, title: orderRef, status, partyId: sale.partyId, code, data: { orderRef } });
      await this.comms.send('event.changed', { phone: sale.buyerPhone, email: sale.buyerEmail }, { event: ev.name, body: body(code) }, { type: 'event', id: ev.id });
      sent++;
    }
    return { sent };
  }

  /* ---------------------------------------------------------------- one screen per event */

  dashboard(user: SessionUser, slug: string) {
    assertEvents(user, 'view');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const { sm, records, tickets: revenue, other, costs } = await this.money(tx, ev);
      const of = (kind: string) => records.filter((r) => r.kind === kind);
      const sold = await tx
        .select({ n: sql<number>`count(*)`.mapWith(Number) })
        .from(tickets)
        .where(and(eq(tickets.eventId, ev.id), inArray(tickets.status, ['valid', 'used'])));
      const cheapest = sm.byType.reduce((min, b) => {
        const price = (b.ticketType as { price: bigint }).price;
        return !min || (price > 0n && price < min) ? price : min;
      }, 0n);
      const scores = of('survey').flatMap((r) => (typeof r.data.score === 'number' ? [r.data.score] : []));
      const now = this.clock.now();
      return {
        money: { tickets: revenue, other, costs, profit: revenue + other - costs, budget: sm.budget, breakEvenTickets: breakEven(costs > sm.budget ? costs : sm.budget, other, revenue, sm.sold, cheapest) },
        sales: { sold: sm.sold, capacity: sm.capacity, issued: sold[0]!.n, comps: sm.comps, refunded: sm.refunded },
        permits: of('permit').map((r) => ({ id: r.id, title: r.title, status: r.endsAt && r.endsAt < now ? 'expired' : r.status, expiresAt: r.endsAt })),
        openIncidents: of('incident').filter((r) => r.status === 'open').length,
        survey: { asked: of('survey').length, answered: scores.length, nps: nps(scores) },
        nps: nps(scores),
      };
    });
  }
}
