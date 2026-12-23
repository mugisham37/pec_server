/** S18 sales pipeline and buyer funds (held for the seller: liability 2610, not PEC income). */
import { Injectable } from '@nestjs/common';
import { and, eq, gte, ilike, inArray, isNotNull, ne, or, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { transactions } from '../database/schema/finance.js';
import { users } from '../database/schema/identity.js';
import { commissions, dealPayments, deals, landlords } from '../database/schema/real-estate.js';
import { rentalRecords } from '../database/schema/rentals.js';
import { BillsService } from '../finance/bills/bills.service.js';
import { addDays, daysBetween, kigaliDate, periodOf, at } from '../domain/dates.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { SearchService } from '../shared/search/search.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { checkVersion } from '../finance/finance.shared.js';
import { keyset, like } from './keyset.js';
import { activity, assertRe, bump, byKey, DEPT, payAccount, searchable } from './common.js';
import type * as s from './real-estate.schemas.js';
import * as v from './views.js';

type Deal = typeof deals.$inferSelect;
const fmt = (n: bigint) => n.toLocaleString('en-US');
const out = ({ companyId: _, ...d }: Deal) => d;
const dealValue = (d: Deal) => d.agreedPrice ?? (d.offer ? BigInt((d.offer as { amount: string }).amount) : d.price);

export function pipelineKpis(list: Deal[], asOf: string) {
  const active = list.filter((d) => d.stage === 'listed' || d.stage === 'offer' || d.stage === 'under-contract');
  const done = list.filter((d) => d.stage === 'completed' && d.closedAt);
  return {
    active: active.length,
    pipeline: v.sumOf(active, dealValue),
    expectedCommission: v.sumOf(active, (d) => v.commissionOn(dealValue(d), d.commissionBps)),
    receivedFromBuyers: v.sumOf(active, (d) => d.paid),
    contractValue: v.sumOf(active.filter((d) => d.stage === 'under-contract'), (d) => d.agreedPrice ?? d.price),
    completedThisYear: done.filter((d) => d.closedAt!.startsWith(asOf.slice(0, 4))).map(out),
    avgDaysToClose: done.length ? done.reduce((sum, d) => sum + daysBetween(kigaliDate(d.createdAt), d.closedAt!), 0) / done.length : null,
  };
}

export const coAgentShare = (commission: bigint, pct: number) => (commission * BigInt(Math.round(pct * 100))) / 10_000n;

@Injectable()
export class DealsService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly search: SearchService,
    private readonly numbering: NumberingService,
    private readonly ledger: LedgerService,
    private readonly bills: BillsService,
  ) {}

  /**
   * Once a sale has earned its commission, each co-agent's share is booked as an approved bill: it comes off sale
   * commission income and is owed to them until Finance pays it. Each co-agent is posted once.
   */
  async splitCommission(tx: Tx, dealRef: string) {
    const [d] = await tx.select().from(deals).where(eq(deals.ref, dealRef));
    if (!d) return;
    const [fee] = await tx.select().from(commissions).where(and(eq(commissions.source, 'sale'), eq(commissions.sourceId, d.id)));
    if (!fee) return;
    const shares = await tx
      .select()
      .from(rentalRecords)
      .where(and(eq(rentalRecords.kind, 'co-agents'), eq(rentalRecords.status, 'agreed'), sql`${rentalRecords.data}->>'dealRef' = ${dealRef}`))
      .for('update');
    const today = this.clock.today();
    for (const share of shares) {
      const amount = coAgentShare(fee.amount, Number(share.data.sharePct));
      if (amount <= 0n) continue;
      const bill = await this.bills.createApproved(tx, {
        supplierName: share.data.name as string,
        supplierRef: share.ref,
        departmentId: DEPT,
        ledgerCode: LEDGER.saleCommission,
        description: `Co-agent share (${share.data.sharePct}%) – ${d.ref} ${d.title}`,
        net: amount,
        vat: 0n,
        withholding: 0n,
        billDate: today,
        dueDate: addDays(today, 30),
        sourceType: 'co-agent',
        sourceId: share.id,
      });
      await tx.update(rentalRecords).set({ status: 'posted', amount, data: { ...share.data, billRef: bill!.ref }, version: share.version + 1 }).where(eq(rentalRecords.id, share.id));
    }
  }

  private async views(tx: Tx, list: Deal[]) {
    if (!list.length) return [];
    const owners = await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, list.map((d) => d.ownerId)));
    const fees = await tx.select().from(commissions).where(inArray(commissions.sourceId, list.map((d) => d.id)));
    return list.map((d) => {
      const fee = fees.find((c) => c.source === 'sale' && c.sourceId === d.id);
      return { deal: out(d), owner: owners.find((u) => u.id === d.ownerId), commission: fee && (({ companyId: _, ...c }) => c)(fee) };
    });
  }

  list(query: s.In<typeof s.dealsQuery>) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const k = keyset(query, { ref: deals.ref, title: deals.title, price: deals.price, expectedCloseDate: deals.expectedCloseDate, createdAt: deals.createdAt }, 'ref', deals.id);
      const needle = query.q ? like(query.q) : undefined;
      const where = and(
        query.stage ? eq(deals.stage, query.stage) : undefined,
        query.ownerId ? eq(deals.ownerId, query.ownerId) : undefined,
        query.kind ? inArray(deals.kind, query.kind) : undefined,
        query.board ? and(ne(deals.stage, 'withdrawn'), or(ne(deals.stage, 'completed'), gte(deals.closedAt, `${asOf.slice(0, 4)}-01-01`))) : undefined,
        needle ? or(ilike(deals.ref, needle), ilike(deals.title, needle), ilike(deals.buyer, needle), ilike(deals.seller, needle), ilike(deals.location, needle)) : undefined,
      );
      const found = await tx.select({ row: deals, id: deals.id, key: k.key }).from(deals).where(and(where, k.after)).orderBy(...k.orderBy).limit(query.limit + 1);
      const page = k.page(found, query.limit);
      const items = await this.views(tx, page.items.map((r) => r.row));
      // Counts, column totals and KPIs come with the first page only.
      if (query.cursor) return { nextCursor: page.nextCursor, items };
      const value = sql<string>`coalesce(${deals.agreedPrice}, (${deals.offer}->>'amount')::bigint, ${deals.price})`;
      const byStage = await tx.select({ stage: deals.stage, count: sql<number>`count(*)`.mapWith(Number), value: sql<string>`coalesce(sum(${value}), 0)` }).from(deals).where(where).groupBy(deals.stage);
      // Open deals plus this year's completions are all the KPIs list; the average is over every completion.
      const current = await tx
        .select()
        .from(deals)
        .where(or(inArray(deals.stage, ['listed', 'offer', 'under-contract']), and(eq(deals.stage, 'completed'), gte(deals.closedAt, `${asOf.slice(0, 4)}-01-01`))));
      const [{ avg }] = await tx
        .select({ avg: sql<number | null>`avg(${deals.closedAt} - (${deals.createdAt} at time zone 'Africa/Kigali')::date)`.mapWith(Number) })
        .from(deals)
        .where(and(eq(deals.stage, 'completed'), isNotNull(deals.closedAt)));
      const stages = byStage.map((r) => ({ stage: r.stage, count: r.count, value: BigInt(r.value) }));
      return { nextCursor: page.nextCursor, total: stages.reduce((n, r) => n + r.count, 0), items, stages, kpis: { ...pipelineKpis(current, asOf), avgDaysToClose: avg } };
    });
  }

  get(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [d] = await tx.select().from(deals).where(eq(deals.ref, ref));
      if (!d) throw new AppError('not-found', 'Sale not found.');
      const [view] = await this.views(tx, [d]);
      const receipts = await tx
        .select({ id: transactions.id, ref: transactions.ref, date: transactions.date, amount: transactions.amount })
        .from(dealPayments)
        .innerJoin(transactions, eq(transactions.id, dealPayments.transactionId))
        .where(eq(dealPayments.dealId, d.id))
        .orderBy(transactions.date);
      return { ...view!, receipts, activity: await activity(tx, [d.id]) };
    });
  }

  create(user: SessionUser, input: s.In<typeof s.listingSchema>) {
    assertRe(user, 'create');
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const ref = await this.numbering.next(tx, companyId, 'sale');
      const today = this.clock.today();
      const { commissionPct, ...rest } = input;
      const [d] = await tx
        .insert(deals)
        .values({ ...rest, companyId, createdBy: user.userId, ref, commissionBps: Math.round(commissionPct * 100), stageEnteredAt: today, ownerId: user.userId, expectedCloseDate: addDays(today, 90) })
        .returning();
      await this.audit.record({ action: 'create', entity: 'deal', entityId: d!.id, entityRef: ref, summary: `Listed ${d!.title} for ${fmt(d!.price)} RWF` });
      await searchable(this.search, tx, 'deal', d!.id, `${ref} · ${d!.title}`, `/real-estate/sales/${ref}`, d!.location);
      return out(d!);
    });
  }

  private async lock(tx: Tx, ref: string) {
    const [d] = await tx.select().from(deals).where(byKey(deals, ref)).for('update');
    if (!d) throw new AppError('not-found', 'Sale not found.');
    return d;
  }

  /** Stage move with its guard. Completing creates the (outstanding) sale commission. */
  moveStage(user: SessionUser, ref: string, input: s.In<typeof s.stageSchema>, match?: number) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const d = await this.lock(tx, ref);
      checkVersion(d.version, match);
      const today = this.clock.today();
      const to = input.stage;
      const err = v.dealMoveError(d, to, input, today);
      if (err) throw new AppError(err.startsWith('Buyer still owes') ? 'conflict' : 'invalid', err);
      const patch: Partial<typeof deals.$inferInsert> = { stage: to, stageEnteredAt: today };
      if (to === 'offer') Object.assign(patch, { buyer: (input.buyer || d.buyer)!, offer: { amount: input.offerAmount!.toString(), expiresOn: input.offerExpires! } });
      if (to === 'listed') Object.assign(patch, { offer: null, withdrawnReason: null, ...(d.stage === 'offer' && { buyer: null }) });
      if (to === 'under-contract') Object.assign(patch, { agreedPrice: input.agreedPrice!, agreementDocument: input.agreementDocument ?? d.agreementDocument });
      if (to === 'withdrawn') patch.withdrawnReason = input.reason!;
      if (to === 'completed') Object.assign(patch, { closedAt: today, titleTransferOn: input.titleTransferOn! });
      const [next] = await tx.update(deals).set({ ...patch, version: bump(deals.version) }).where(eq(deals.id, d.id)).returning();

      let commission;
      if (to === 'completed') {
        const basis = d.agreedPrice ?? d.price;
        const [seller] = await tx.select({ id: landlords.id }).from(landlords).where(eq(landlords.name, d.seller)).limit(1);
        const [row] = await tx
          .insert(commissions)
          .values({
            companyId,
            createdBy: user.userId,
            ref: await this.numbering.next(tx, companyId, 'commission'),
            landlordId: seller?.id,
            propertyId: d.propertyId,
            source: 'sale',
            sourceId: d.id,
            period: periodOf(today),
            basis,
            rateBps: d.commissionBps,
            amount: v.commissionOn(basis, d.commissionBps),
          })
          .returning();
        const { companyId: _, ...fee } = row!;
        commission = fee;
        await this.splitCommission(tx, d.ref);
      }
      await this.audit.record({ action: 'update', entity: 'deal', entityId: d.id, entityRef: d.ref, summary: `Moved ${d.title} to ${v.STAGE_NAME[to]}`, diff: { stage: [d.stage, to] } });
      return { deal: out(next!), commission };
    });
  }

  buyerPayment(user: SessionUser, ref: string, input: s.In<typeof s.buyerPaymentSchema>) {
    assertRe(user, 'edit');
    const today = this.clock.today();
    const date = input.date ?? today;
    if (date > today) throw new AppError('invalid', "Date can't be in the future.");
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const d = await this.lock(tx, ref);
      if (d.stage !== 'under-contract') throw new AppError('conflict', 'Buyer payments are recorded once the sale is under contract.');
      const owed = (d.agreedPrice ?? d.price) - d.paid;
      if (input.amount > owed) throw new AppError('invalid', `Amount can't be more than the ${fmt(owed)} RWF still owed.`);
      const moved = await this.ledger.moveMoney(tx, {
        accountId: await payAccount(tx, input.method, input.accountId),
        amount: input.amount,
        direction: 'in',
        ledgerCode: LEDGER.buyerFunds,
        departmentId: DEPT,
        date,
        memo: `Buyer payment – ${d.title}`,
        source: { type: 'deal', id: d.id, ref: d.ref },
        counterparty: d.buyer ?? 'Buyer',
        reference: input.reference || d.ref,
        method: input.method,
      });
      await tx.insert(dealPayments).values({ companyId, createdBy: user.userId, dealId: d.id, amount: input.amount, method: input.method, paidAt: date === today ? this.clock.now() : new Date(at(date, '12:00')), reference: input.reference, transactionId: moved.transactionId });
      const [next] = await tx.update(deals).set({ paid: d.paid + input.amount, version: bump(deals.version) }).where(eq(deals.id, d.id)).returning();
      await this.audit.record({ action: 'update', entity: 'deal', entityId: d.id, entityRef: d.ref, summary: `Buyer paid ${fmt(input.amount)} RWF${input.reference ? ` (${input.reference})` : ''} · ${moved.ref}` });
      return { deal: out(next!), paid: d.paid + input.amount, owed: owed - input.amount, receipt: moved.ref };
    });
  }
}
