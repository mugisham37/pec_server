import { assertNoPayoutInFlight } from '../payments/in-flight.js';
/** S15/S16: statements, payouts, commissions, adjustments and rates. */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, eq, ilike, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { approvals, approvalSteps, transactions } from '../database/schema/index.js';
import { commissionAdjustments, commissions, deals, landlords, payouts, properties } from '../database/schema/real-estate.js';
import { addMonths, kigaliDate, lastPeriods, periodOf } from '../domain/dates.js';
import { check } from '../domain/permissions.js';
import { withinLimit } from '../domain/rules.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { ApprovalHandlerRegistry } from '../shared/approvals/handlers.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { toPermissionUser, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { BookRepository, found, type Book } from './book.repository.js';
import { checkVersion } from '../finance/finance.shared.js';
import { keyset, like } from './keyset.js';
import { collections, saleCommissions } from './queries.js';
import { assertRe, bump, byKey, DEPT, payAccount } from './common.js';
import { setRate } from './rates.js';
import type * as s from './real-estate.schemas.js';
import * as v from './views.js';

const fmt = (n: bigint) => n.toLocaleString('en-US');
const canEditRates = (u: SessionUser) => u.role === 'finance-manager' || u.role === 'ceo';

@Injectable()
export class LandlordMoneyService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly books: BookRepository,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly ledger: LedgerService,
    private readonly approvalsService: ApprovalsService,
    private readonly registry: ApprovalHandlerRegistry,
  ) {}

  onModuleInit() {
    this.registry.register({
      type: 'payout',
      onApproved: (tx, id) => this.decidePayout(tx, id, 'approved'),
      onRejected: (tx, id) => this.decidePayout(tx, id, 'rejected'),
    });
    this.registry.register({
      type: 'commission-adjustment',
      onApproved: (tx, id) => this.decideAdjustment(tx, id, 'approved'),
      onRejected: (tx, id) => this.decideAdjustment(tx, id, 'rejected'),
    });
  }

  private async decidePayout(tx: Tx, id: string, status: 'approved' | 'rejected') {
    const rows = await tx.update(payouts).set({ status, version: bump(payouts.version) }).where(and(eq(payouts.id, id), eq(payouts.status, 'pending-approval'))).returning({ id: payouts.id });
    if (!rows.length) throw new AppError('conflict', 'This payout is no longer waiting for approval.');
  }

  /** `id` is the commission's. */
  private async decideAdjustment(tx: Tx, id: string, status: 'approved' | 'rejected') {
    const [adj] = await tx
      .update(commissionAdjustments)
      .set({ status, version: bump(commissionAdjustments.version) })
      .where(and(eq(commissionAdjustments.commissionId, id), eq(commissionAdjustments.status, 'pending')))
      .returning();
    if (!adj) throw new AppError('conflict', 'No adjustment is waiting on this commission.');
    if (status === 'rejected') return;
    const rows = await tx.update(commissions).set({ amount: adj.amount, version: bump(commissions.version) }).where(and(eq(commissions.id, id), eq(commissions.status, 'earned'))).returning({ id: commissions.id });
    if (!rows.length) throw new AppError('conflict', 'This commission was already received; adjust it with a journal.');
  }

  /** The records of one landlord. */
  private read<T>(slug: string, fn: (tx: Tx, book: Book, asOf: string) => T | Promise<T>) {
    return this.tx.withTx(async (tx) => {
      const [l] = await tx.select({ id: landlords.id }).from(landlords).where(eq(landlords.slug, slug));
      if (!l) throw new AppError('not-found', 'Landlord not found.');
      return fn(tx, await this.books.load(tx, { landlordIds: [l.id] }), this.clock.today());
    });
  }

  private async landlordPage(tx: Tx, query: s.In<typeof s.listQuery>) {
    const k = keyset(query, { name: landlords.name, createdAt: landlords.createdAt }, 'name', landlords.id);
    const where = query.q ? ilike(landlords.name, like(query.q)) : undefined;
    const found = await tx.select({ id: landlords.id, key: k.key }).from(landlords).where(and(where, k.after)).orderBy(...k.orderBy).limit(query.limit + 1);
    const total = query.cursor ? undefined : (await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(landlords).where(where))[0]!.total;
    const page = k.page(found, query.limit);
    const ids = page.items.map((r) => r.id);
    const book = await this.books.load(tx, { landlordIds: ids });
    return { nextCursor: page.nextCursor, total, book, rows: ids.map((id) => book.landlords.find((l) => l.id === id)!) };
  }

  summaries(query: s.In<typeof s.listQuery>, period?: string) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const current = period ?? periodOf(asOf);
      const { book, rows, ...page } = await this.landlordPage(tx, query);
      return {
        ...page,
        items: rows.map((landlord) => {
          const props = book.properties.filter((p) => p.landlordId === landlord.id && p.status === 'active');
          const units = book.units.filter((u) => props.some((p) => p.id === u.propertyId));
          const last = v.landlordStatement(book, landlord, periodOf(addMonths(`${current}-01`, -1)), asOf);
          return {
            landlord,
            properties: props,
            units: units.length,
            occupied: units.filter((u) => book.leases.some((l) => l.unitId === u.id && v.isActiveLease(l, asOf))).length,
            current: v.landlordStatement(book, landlord, current, asOf),
            last,
            state: v.payoutState(last),
          };
        }),
      };
    });
  }

  statement(user: SessionUser, slug: string, period: string) {
    return this.read(slug, async (tx, book, asOf) => {
      const landlord = found(book.landlords.find((l) => l.slug === slug), 'Landlord');
      const statement = v.landlordStatement(book, landlord, period, asOf);
      const card = v.payoutState(statement);
      const steps = card.payout
        ? await tx
            .select({ step: approvalSteps.step, approverRole: approvalSteps.approverRole, decision: approvalSteps.decision, approverId: approvalSteps.approverId, comment: approvalSteps.comment, decidedAt: approvalSteps.decidedAt, dueAt: approvalSteps.dueAt })
            .from(approvalSteps)
            .innerJoin(approvals, eq(approvals.id, approvalSteps.approvalId))
            .where(and(eq(approvals.subjectType, 'payout'), eq(approvals.subjectId, card.payout.id)))
            .orderBy(asc(approvalSteps.step))
        : [];
      const props = book.properties.filter((p) => p.landlordId === landlord.id);
      const paidBy = card.payout?.transactionId;
      const [paid] = paidBy ? await tx.select({ ref: transactions.ref }).from(transactions).where(eq(transactions.id, paidBy)) : [];
      return {
        route: await this.approvalsService.preview(tx, { subjectType: 'payout', amount: statement.remaining, departmentId: DEPT, requesterId: user.userId }),
        transactionRef: paid?.ref,
        landlord,
        statement,
        prev: v.landlordStatement(book, landlord, periodOf(addMonths(`${period}-01`, -1)), asOf),
        card,
        approvals: steps,
        history: book.payouts.filter((p) => p.landlordId === landlord.id).sort((a, b) => b.period.localeCompare(a.period) || b.createdAt.getTime() - a.createdAt.getTime()),
        properties: props.map((property) => ({ property, occupancy: v.occupancy(book, asOf, property.id) })),
        months: Array.from({ length: 6 }, (_, i) => periodOf(addMonths(`${periodOf(asOf)}-01`, i - 5))).map((p) => {
          const m = v.landlordStatement(book, landlord, p, asOf);
          return { period: p, collected: m.collected, owed: m.owed, commission: m.commission };
        }),
        tenants: book.leases.filter((l) => v.isActiveLease(l, asOf) && props.some((p) => book.units.some((u) => u.id === l.unitId && u.propertyId === p.id))).length,
      };
    });
  }

  requestPayout(user: SessionUser, slug: string, input: s.In<typeof s.payoutSchema>) {
    const asOf = this.clock.today();
    const me = toPermissionUser(user);
    const ctx = { asOf, grants: user.permissions, department: DEPT };
    // Property managers raise payouts; Finance can raise one straight from the statement too.
    if (!check(me, 'real-estate', 'create', ctx).ok && !check(me, 'transactions', 'create', { asOf, grants: user.permissions }).ok) throw new AppError('forbidden', "You can't request payouts.");
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      // Serialises payout requests per landlord.
      const [locked] = await tx.select({ id: landlords.id }).from(landlords).where(z.uuid().safeParse(slug).success ? eq(landlords.id, slug) : eq(landlords.slug, slug)).for('update');
      if (!locked) throw new AppError('not-found', 'Landlord not found.');
      const book = await this.books.load(tx, { landlordIds: [locked.id] });
      const landlord = book.landlords.find((l) => l.id === locked.id)!;
      const st = v.landlordStatement(book, landlord, input.period, asOf);
      if (st.payouts.some((p) => p.status !== 'paid')) throw new AppError('conflict', 'A payout for this month is already waiting. Finish that one first.');
      if (st.remaining <= 0n) throw new AppError('conflict', st.remaining < 0n ? `${landlord.name} owes PEC ${fmt(-st.remaining)} RWF. It will be deducted next month.` : 'Nothing is owed for this month.');
      const amount = input.amount ?? st.remaining;
      if (amount > st.remaining) throw new AppError('invalid', `Amount must be between 1 and ${fmt(st.remaining)} RWF.`);
      if (amount < st.remaining && !input.note) throw new AppError('invalid', 'Add a reason for the partial payment.');

      const ref = await this.numbering.next(tx, companyId, 'payout');
      const direct = check(me, 'transactions', 'approve', { asOf, grants: user.permissions, amount: Number(amount) }).ok && withinLimit(user.role, Number(amount), me.approvalLimit);
      const [payout] = await tx
        .insert(payouts)
        .values({
          companyId,
          createdBy: user.userId,
          ref,
          landlordId: landlord.id,
          period: input.period,
          gross: st.collected,
          commission: st.commission,
          deductions: st.expensesTotal,
          carried: st.carried || null,
          net: amount,
          method: input.method,
          note: input.note,
          status: direct ? 'approved' : 'pending-approval',
        })
        .returning();
      let route: string[] = [];
      if (!direct) {
        ({ route } = await this.approvalsService.submit(tx, {
          subjectType: 'payout',
          subjectId: payout!.id,
          subjectRef: ref,
          title: `Landlord payout – ${landlord.name} (${input.period})`,
          amount,
          departmentId: DEPT,
          requesterId: user.userId,
        }));
        if (!route.length) await this.decidePayout(tx, payout!.id, 'approved');
      }
      await this.audit.record({
        action: 'create',
        entity: 'payout',
        entityId: payout!.id,
        entityRef: ref,
        summary: route.length ? `Requested approval for ${fmt(amount)} RWF payout to ${landlord.name}` : `Approved ${fmt(amount)} RWF payout to ${landlord.name} within limit`,
      });
      const { companyId: _, ...out } = payout!;
      return { payout: { ...out, status: route.length ? ('pending-approval' as const) : ('approved' as const) }, route };
    });
  }

  payPayout(ref: string, accountId?: string) {
    return this.tx.withTx(async (tx) => {
      const [p] = await tx.select().from(payouts).where(byKey(payouts, ref)).for('update');
      if (!p) throw new AppError('not-found', 'Payout not found.');
      if (p.status === 'paid') throw new AppError('conflict', 'This payout was already paid.');
      if (p.status !== 'approved') throw new AppError('conflict', 'This payout is still waiting for approval.');
      await assertNoPayoutInFlight(tx, p.id);
      const [landlord] = await tx.select({ id: landlords.id, name: landlords.name }).from(landlords).where(eq(landlords.id, p.landlordId));
      const moved = await this.ledger.moveMoney(tx, {
        accountId: await payAccount(tx, p.method, accountId),
        amount: p.net,
        direction: 'out',
        ledgerCode: LEDGER.payouts,
        departmentId: DEPT,
        date: this.clock.today(),
        memo: `Landlord payout ${p.period} – ${landlord!.name}`,
        source: { type: 'payout', id: p.id, ref: p.ref },
        partyId: landlord!.id,
        counterparty: landlord!.name,
        reference: p.ref,
        method: (p.method ?? 'bank') as 'bank' | 'momo',
      });
      await tx.update(payouts).set({ status: 'paid', paidAt: this.clock.now(), transactionId: moved.transactionId, version: bump(payouts.version) }).where(eq(payouts.id, p.id));
      await this.audit.record({ action: 'update', entity: 'payout', entityId: p.id, entityRef: p.ref, summary: `Paid ${fmt(p.net)} RWF to ${landlord!.name}`, diff: { status: [p.status, 'paid'] } });
      return { ref: p.ref, amount: p.net, landlord: landlord!.name, transactionRef: moved.ref };
    });
  }

  commissions(query: s.In<typeof s.commissionsQuery>) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const periods = query.periods ?? [periodOf(asOf)];
      const end = [...periods].sort().at(-1)!;
      const prev = periods.map((p) => periodOf(addMonths(`${p}-01`, -periods.length)));
      const chart = lastPeriods(query.chartMonths, `${end}-01`);
      const all = [...new Set([...periods, ...prev, ...chart])];
      const paid = await tx.select().from(payouts).where(and(inArray(payouts.period, all), eq(payouts.status, 'paid')));
      const input: v.LedgerInput = {
        ...(await this.books.master(tx)),
        collections: await collections(tx, all, asOf),
        payouts: paid.map(({ companyId: _, ...p }) => ({ ...p, paidOn: p.paidAt ? kigaliDate(p.paidAt) : null })),
        sales: await saleCommissions(tx, all),
      };
      const charted = v.commissionLedger(input, chart);
      return {
        rows: v.commissionLedger(input, periods),
        series: chart.map((period) => ({
          period,
          rent: v.sumOf(charted.filter((r) => r.period === period && r.source === 'rent'), (r) => r.amount),
          sale: v.sumOf(charted.filter((r) => r.period === period && r.source === 'sale'), (r) => r.amount),
        })),
        prevRows: v.commissionLedger(input, prev),
      };
    });
  }

  private async lockCommission(tx: Tx, ref: string) {
    const [c] = await tx.select().from(commissions).where(byKey(commissions, ref)).for('update');
    if (!c) throw new AppError('not-found', 'Commission not found.');
    return c;
  }

  /** A sale fee paid in directly: books the receipt (4010) and marks the commission received. */
  receive(ref: string, input: s.In<typeof s.receiveSchema>) {
    if (input.date > this.clock.today()) throw new AppError('invalid', "Date can't be in the future.");
    return this.tx.withTx(async (tx) => {
      const c = await this.lockCommission(tx, ref);
      if (c.status === 'paid') throw new AppError('conflict', 'This commission was already received.');
      const [deal] = await tx.select({ title: deals.title, seller: deals.seller }).from(deals).where(eq(deals.id, c.sourceId));
      const moved = await this.ledger.moveMoney(tx, {
        accountId: await payAccount(tx, input.method, input.accountId),
        amount: c.amount,
        direction: 'in',
        ledgerCode: LEDGER.saleCommission,
        departmentId: DEPT,
        date: input.date,
        memo: `Sale commission – ${deal?.title ?? c.ref}`,
        source: { type: 'deal', id: c.sourceId, ref: c.ref },
        counterparty: deal?.seller ?? 'Seller',
        reference: input.reference,
        method: input.method,
      });
      const [row] = await tx.update(commissions).set({ status: 'paid', receivedAt: input.date, transactionId: moved.transactionId, version: bump(commissions.version) }).where(eq(commissions.id, c.id)).returning();
      await this.audit.record({ action: 'update', entity: 'commission', entityId: c.id, entityRef: c.ref, summary: `Commission ${c.ref} received · ${fmt(c.amount)} RWF` });
      const { companyId: _, ...out } = row!;
      return out;
    });
  }

  adjust(user: SessionUser, ref: string, input: s.In<typeof s.adjustmentSchema>) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const c = await this.lockCommission(tx, ref);
      if (c.status === 'paid') throw new AppError('conflict', 'This commission was already received; adjust it with a journal.');
      if (input.amount === c.amount) throw new AppError('invalid', 'The new amount is the same as the current one.');
      // A second pending adjustment hits the partial unique index (409).
      await tx.insert(commissionAdjustments).values({ companyId, createdBy: user.userId, commissionId: c.id, amount: input.amount, reason: input.reason, requestedById: user.userId });
      const { route } = await this.approvalsService.submit(tx, {
        subjectType: 'commission-adjustment',
        subjectId: c.id,
        subjectRef: c.ref,
        title: `Commission ${c.ref}: ${fmt(c.amount)} → ${fmt(input.amount)} RWF`,
        amount: input.amount > c.amount ? input.amount - c.amount : c.amount - input.amount,
        // Not an operating department: the default ladder then starts at the finance manager (S18).
        departmentId: 'finance',
        requesterId: user.userId,
      });
      if (!route.length) await this.decideAdjustment(tx, c.id, 'approved');
      await this.audit.record({ action: 'update', entity: 'commission', entityId: c.id, entityRef: c.ref, summary: `Asked to adjust commission ${c.ref} to ${fmt(input.amount)} RWF: ${input.reason}`, diff: { amount: [c.amount, input.amount] } });
      return { ref: c.ref, approverRole: route[0] ?? null };
    });
  }

  rules(query: s.In<typeof s.listQuery>) {
    return this.tx.withTx(async (tx) => {
      const { book, rows, ...page } = await this.landlordPage(tx, query);
      return { ...page, items: rows.map((landlord) => ({ landlord, properties: book.properties.filter((p) => p.landlordId === landlord.id) })) };
    });
  }

  setLandlordRate(user: SessionUser, id: string, bps: number, match?: number) {
    if (!canEditRates(user)) throw new AppError('forbidden', 'Only the finance manager or CEO can change commission rates.');
    return this.tx.withTx(async (tx) => {
      const [l] = await tx.select().from(landlords).where(eq(landlords.id, id)).for('update');
      if (!l) throw new AppError('not-found', 'Landlord not found.');
      checkVersion(l.version, match);
      await setRate(tx, { landlordId: id }, l.commissionBps, bps, this.clock.today());
      await this.audit.record({ action: 'update', risk: 'medium', entity: 'landlord', entityId: id, entityRef: l.name, summary: `Default commission for ${l.name} set to ${bps / 100}%`, diff: { commissionBps: [l.commissionBps, bps] } });
      return { ok: true };
    });
  }

  setPropertyRate(user: SessionUser, id: string, bps: number | null, match?: number) {
    if (!canEditRates(user)) throw new AppError('forbidden', 'Only the finance manager or CEO can change commission rates.');
    return this.tx.withTx(async (tx) => {
      const [p] = await tx.select().from(properties).where(eq(properties.id, id)).for('update');
      if (!p) throw new AppError('not-found', 'Property not found.');
      checkVersion(p.version, match);
      await setRate(tx, { landlordId: p.landlordId, propertyId: id }, p.commissionBps, bps, this.clock.today());
      await this.audit.record({
        action: 'update',
        risk: 'medium',
        entity: 'property',
        entityId: id,
        entityRef: p.name,
        summary: bps === null ? `Commission for ${p.name} follows the landlord's default` : `Commission for ${p.name} set to ${bps / 100}%`,
        diff: { commissionBps: [p.commissionBps, bps] },
      });
      return { ok: true };
    });
  }
}
