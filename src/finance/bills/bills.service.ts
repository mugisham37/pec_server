import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, gte, lte, getTableColumns, asc, eq, ilike, inArray, isNotNull, isNull, ne, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { bills, journalEntries } from '../../database/schema/finance.js';
import { approvals, approvalSteps } from '../../database/schema/operations.js';
import { TxService } from '../../database/tx.service.js';
import { addDays, daysBetween } from '../../domain/dates.js';
import { check } from '../../domain/permissions.js';
import { loadActor } from '../../shared/approvals/actor.js';
import { ApprovalsService } from '../../shared/approvals/approvals.service.js';
import { ApprovalHandlerRegistry, type ApprovalSubjectHandler } from '../../shared/approvals/handlers.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { NumberingService } from '../../shared/numbering/numbering.service.js';
import { keyset } from '../../shared/pagination.js';
import { SearchService } from '../../shared/search/search.service.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { type billPatch, type billQuery, type billSchema } from '../finance.schemas.js';
import { assertUndoable, checkVersion, fmt, found } from '../finance.shared.js';
import { LEDGER } from '../ledger/accounts.js';
import { LedgerService } from '../ledger/ledger.service.js';

export type BillInput = z.output<typeof billSchema> & { sourceType?: string; sourceId?: string; capturedFrom?: 'email' | 'upload' | 'manual' };
type BillRow = typeof bills.$inferSelect;

export const billTotal = (b: { net: bigint; vat: bigint; withholding: bigint }) => b.net + b.vat - b.withholding;

/** Fields a reviewer must confirm before approving. */
export function billError(b: { supplierName: string; supplierRef: string | null; billDate: string; dueDate: string; net: bigint; vat: bigint; withholding: bigint; ledgerCode: string }) {
  if (!b.supplierName.trim()) return 'Pick the supplier.';
  if (!b.supplierRef?.trim()) return 'Bill number is required.';
  if (b.dueDate < b.billDate) return 'Due date looks wrong — please confirm.';
  if (b.net <= 0n) return 'Amount before VAT must be a whole RWF amount above 0.';
  if (b.vat < 0n) return 'VAT must be a whole RWF amount.';
  if (billTotal(b) <= 0n) return 'Withholding can\'t be more than the bill.';
  if (!b.ledgerCode) return 'Pick a category.';
  return undefined;
}

const statusOfView = { 'to-review': 'draft', awaiting: 'pending-approval', approved: 'approved', scheduled: 'approved', paid: 'paid' } as const;

@Injectable()
export class BillsService implements OnModuleInit, ApprovalSubjectHandler {
  readonly type = 'bill';

  constructor(
    private readonly tx: TxService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly approvalsService: ApprovalsService,
    private readonly registry: ApprovalHandlerRegistry,
    private readonly search: SearchService,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.registry.register(this);
  }

  list(q: z.output<typeof billQuery>) {
    const view = q.view === 'all' ? undefined : q.view;
    // "paid" and "all" newest first; the queues by due date.
    const newest = q.view === 'paid' || q.view === 'all';
    const amount = sql`${bills.net} + ${bills.vat} - ${bills.withholding}`;
    const number = sql<string>`coalesce(${bills.supplierRef}, ${bills.ref})`;
    const where = and(
      view ? eq(bills.status, statusOfView[view]) : undefined,
      view === 'approved' ? isNull(bills.scheduledFor) : view === 'scheduled' ? isNotNull(bills.scheduledFor) : undefined,
      q.departmentId ? eq(bills.departmentId, q.departmentId) : undefined,
      q.from ? gte(bills.billDate, q.from) : undefined,
      q.to ? lte(bills.billDate, q.to) : undefined,
      q.q ? or(ilike(bills.supplierName, `%${q.q}%`), ilike(bills.supplierRef, `%${q.q}%`), ilike(bills.ref, `%${q.q}%`), ilike(bills.description, `%${q.q}%`)) : undefined,
    );
    return this.tx.withTx(async (tx) => {
      const k = keyset(q.sort, { supplierName: bills.supplierName, no: number, dueDate: bills.dueDate, billDate: bills.billDate, amount }, newest ? '-billDate' : 'dueDate', bills.id, q.cursor);
      const rows = await tx
        .select({ ...getTableColumns(bills), cursorKey: k.key })
        .from(bills)
        .where(and(where, k.after))
        .orderBy(...k.orderBy)
        .limit(q.limit + 1);
      const page = k.page(rows, q.limit);
      const view = { ...page, items: page.items.map((b) => ({ ...b, total: billTotal(b) })) };
      // Counts and totals with the first page only; later pages reuse them.
      if (q.cursor) return view;
      const [shown] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number), amount: sql<string>`coalesce(sum(${amount}), 0)` }).from(bills).where(where);
      const week = addDays(this.clock.today(), 7);
      const [owed] = await tx
        .select({ total: sql<string>`coalesce(sum(${amount}), 0)`, thisWeek: sql<string>`coalesce(sum(${amount}) filter (where ${bills.dueDate} <= ${week}), 0)` })
        .from(bills)
        .where(inArray(bills.status, ['draft', 'pending-approval', 'approved']));
      const c = (s: SQL) => sql<number>`count(*) filter (where ${s})`.mapWith(Number);
      const [counts] = await tx
        .select({
          toReview: c(sql`${bills.status} = 'draft'`),
          awaiting: c(sql`${bills.status} = 'pending-approval'`),
          approved: c(sql`${bills.status} = 'approved' and ${bills.scheduledFor} is null`),
          scheduled: c(sql`${bills.status} = 'approved' and ${bills.scheduledFor} is not null`),
          paid: c(sql`${bills.status} = 'paid'`),
          all: c(sql`true`),
        })
        .from(bills);
      const { toReview, ...rest } = counts;
      return {
        ...view,
        total: shown.n,
        counts: { ...rest, 'to-review': toReview },
        summary: { total: BigInt(shown.amount), owed: { total: BigInt(owed.total), thisWeek: BigInt(owed.thisWeek), later: BigInt(owed.total) - BigInt(owed.thisWeek) } },
      };
    });
  }

  /** Another live bill from the same supplier with the same number, or same total and text within 45 days. */
  private async duplicateCheck(tx: Tx, bill: BillRow) {
    const same = await tx.select().from(bills).where(and(ne(bills.id, bill.id), ne(bills.status, 'void'), eq(bills.supplierName, bill.supplierName)));
    const duplicate = same.find(
      (b) =>
        (bill.supplierRef && b.supplierRef === bill.supplierRef) ||
        (billTotal(b) === billTotal(bill) && Math.abs(daysBetween(b.billDate, bill.billDate)) <= 45 && b.description === bill.description),
    );
    const last = same.filter((b) => b.billDate <= bill.billDate).sort((a, b) => b.billDate.localeCompare(a.billDate))[0];
    return { duplicate, last };
  }

  get(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(bills).where(eq(bills.ref, ref));
      const bill = found(row, 'Bill');
      const history = await tx
        .select({ approval: approvals, step: approvalSteps })
        .from(approvals)
        .innerJoin(approvalSteps, eq(approvalSteps.approvalId, approvals.id))
        .where(and(eq(approvals.subjectType, 'bill'), eq(approvals.subjectId, bill.id)))
        .orderBy(asc(approvals.id), asc(approvalSteps.step));
      return { ...bill, total: billTotal(bill), ...(await this.duplicateCheck(tx, bill)), approvals: history };
    });
  }

  /** Captured bill waiting for review. Also for other modules (purchase orders). */
  async createDraft(tx: Tx, input: BillInput) {
    const { companyId, userId } = CompanyContext.require();
    const ref = await this.numbering.next(tx, companyId, 'bill');
    const [bill] = await tx.insert(bills).values({ capturedFrom: 'manual', ...input, ref, companyId, createdBy: userId }).onConflictDoNothing().returning();
    if (!bill) throw new AppError('conflict', "This supplier's bill number is already entered.");
    await this.index(tx, bill);
    await this.record(bill, 'create', `Added ${bill.supplierRef ?? ref} from ${bill.supplierName}`);
    return bill;
  }

  /** A cost already authorised elsewhere (closed maintenance ticket): captured, booked and approved in one step. */
  async createApproved(tx: Tx, input: BillInput) {
    const bill = await this.createDraft(tx, input);
    await this.book(tx, bill);
    const [approved] = await this.update(tx, bill, { status: 'approved' });
    return approved;
  }

  create(user: SessionUser, input: BillInput) {
    assertCan(user, 'invoices', 'create', { department: input.departmentId });
    return this.tx.withTx((tx) => this.createDraft(tx, input));
  }

  private index(tx: Tx, b: BillRow) {
    return this.search.index(tx, {
      entityType: 'bill',
      entityId: b.id,
      title: `${b.ref} ${b.supplierName} ${b.supplierRef ?? ''}`.trim(),
      body: b.description,
      href: `/finance/bills?bill=${b.ref}`,
      module: 'invoices',
      departmentId: b.departmentId,
    });
  }

  private record(b: BillRow, action: 'create' | 'update', summary: string, diff?: Record<string, [unknown, unknown]>) {
    return this.audit.record({ action, entity: 'bill', entityId: b.id, entityRef: b.ref, summary, diff });
  }

  private async lock(tx: Tx, where: SQL) {
    const [row] = await tx.select().from(bills).where(where).for('update');
    return found(row, 'Bill');
  }

  private async open(tx: Tx, user: SessionUser, ref: string) {
    const bill = await this.lock(tx, eq(bills.ref, ref));
    assertCan(user, 'invoices', 'edit', { department: bill.departmentId });
    if (bill.status === 'paid' || bill.status === 'void') {
      throw new AppError('conflict', `${bill.supplierRef ?? bill.ref} is ${bill.status === 'void' ? 'rejected' : 'paid'} and can't change.`);
    }
    return bill;
  }

  private update(tx: Tx, bill: BillRow, values: Partial<typeof bills.$inferInsert>) {
    return tx.update(bills).set({ ...values, version: bill.version + 1 }).where(eq(bills.id, bill.id)).returning();
  }

  save(user: SessionUser, ref: string, patch: z.output<typeof billPatch>, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const bill = await this.open(tx, user, ref);
      checkVersion(bill.version, ifMatch);
      // Once routed or booked, the figures are what was approved.
      const locked = (['net', 'vat', 'withholding', 'ledgerCode', 'departmentId', 'supplierName', 'billDate'] as const).filter(
        (k) => patch[k] !== undefined && patch[k] !== bill[k],
      );
      if (bill.status !== 'draft' && locked.length) throw new AppError('conflict', `${bill.ref} is ${bill.status}; reject it to change ${locked.join(', ')}.`);
      const [next] = await this.update(tx, bill, patch);
      await this.index(tx, next);
      await this.record(next, 'update', `Saved ${next.supplierRef ?? next.ref}`);
      return next;
    });
  }

  private async book(tx: Tx, bill: BillRow) {
    const today = this.clock.today();
    const day = (await this.ledger.isLocked(tx, bill.billDate)) ? today : bill.billDate;
    const departmentId = bill.departmentId;
    await this.ledger.post(tx, {
      date: day,
      memo: `Bill ${bill.ref} – ${bill.supplierName}`,
      source: { type: 'bill', id: bill.id, ref: bill.ref },
      lines: [
        { account: bill.ledgerCode, debit: bill.net, departmentId, partyId: bill.supplierId },
        { account: LEDGER.vatInput, debit: bill.vat, departmentId, partyId: bill.supplierId },
        { account: LEDGER.payable, credit: billTotal(bill), departmentId, partyId: bill.supplierId },
        { account: LEDGER.wht, credit: bill.withholding, departmentId, partyId: bill.supplierId },
      ],
    });
  }

  /** Reverses the approval entry (not payments, which carry money). */
  private async unbook(tx: Tx, bill: BillRow, reason: string) {
    const entries = await tx
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.sourceType, 'bill'),
          eq(journalEntries.sourceId, bill.id),
          isNull(journalEntries.reversesId),
          sql`not exists (select 1 from finance.journal_entries r where r.reverses_id = ${journalEntries.id})`,
          sql`not exists (select 1 from finance.transactions t where t.journal_entry_id = ${journalEntries.id})`,
        ),
      );
    for (const e of entries) await this.ledger.reverse(tx, e.id, reason);
  }

  reject(user: SessionUser, ref: string, reason: string) {
    return this.tx.withTx(async (tx) => {
      const bill = await this.open(tx, user, ref);
      if (bill.status === 'pending-approval') await this.approvalsService.cancel(tx, 'bill', bill.id);
      if (bill.status === 'approved') await this.unbook(tx, bill, `rejected ${bill.ref}`);
      await this.update(tx, bill, { status: 'void', rejectReason: reason, scheduledFor: null });
      await this.record(bill, 'update', `Rejected ${bill.supplierRef ?? bill.ref}: ${reason}`, { status: [bill.status, 'void'] });
      return { ref };
    });
  }

  /** Undo of reject: back to review. */
  restore(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const bill = await this.lock(tx, eq(bills.ref, ref));
      assertCan(user, 'invoices', 'edit', { department: bill.departmentId });
      if (bill.status !== 'void') throw new AppError('conflict', `${ref} is not rejected.`);
      assertUndoable(bill.updatedAt, this.clock.now());
      await this.update(tx, bill, { status: 'draft', rejectReason: null });
      await this.record(bill, 'update', `Restored ${bill.ref} to review`, { status: ['void', 'draft'] });
      return { ref };
    });
  }

  schedule(user: SessionUser, ref: string, when: { date: string; accountId: string } | null) {
    return this.tx.withTx(async (tx) => {
      const bill = await this.open(tx, user, ref);
      if (when) {
        if (bill.status !== 'approved') throw new AppError('conflict', 'Approve the bill before scheduling it.');
        if (when.date < this.clock.today()) throw new AppError('invalid', 'Pick today or a later date.');
        await this.ledger.lockAccounts(tx, [when.accountId]);
      }
      await this.update(tx, bill, when ? { scheduledFor: when.date, payFromAccountId: when.accountId } : { scheduledFor: null });
      await this.record(bill, 'update', when ? `Scheduled ${bill.ref} for ${when.date}` : `Unscheduled ${bill.ref}`);
      return { ref };
    });
  }

  /**
   * Within the user's limit the bill is approved now (and paid when `payFrom` is given);
   * above it, it goes to the approval route and waits.
   */
  approve(user: SessionUser, by: { ref: string } | { id: string }, payFrom?: string) {
    return this.tx.withTx(async (tx) => {
      let bill = await this.lock(tx, 'ref' in by ? eq(bills.ref, by.ref) : eq(bills.id, by.id));
      assertCan(user, 'invoices', 'edit', { department: bill.departmentId });
      if (bill.status === 'pending-approval') throw new AppError('conflict', 'This bill is already waiting for approval.');
      if (bill.status === 'paid' || bill.status === 'void') throw new AppError('conflict', `${bill.ref} is ${bill.status}.`);
      if (bill.status === 'draft') {
        const error = billError(bill);
        if (error) throw new AppError('invalid', error);
        const total = billTotal(bill);
        const me = await loadActor(tx, user.userId);
        const direct = check(me, 'invoices', 'approve', { asOf: this.clock.today(), grants: me.grants, amount: Number(total), department: bill.departmentId }).ok
          && me.approvalLimit !== undefined && Number(total) <= me.approvalLimit;
        if (!direct) {
          const { approvalId, route } = await this.approvalsService.submit(tx, {
            subjectType: 'bill',
            subjectId: bill.id,
            subjectRef: bill.ref,
            title: `${bill.supplierName} – ${bill.description}`,
            amount: total,
            departmentId: bill.departmentId,
            requesterId: user.userId,
            category: bill.ledgerCode,
          });
          if (approvalId) {
            await this.update(tx, bill, { status: 'pending-approval', ...(payFrom && { payFromAccountId: payFrom }) });
            await this.record(bill, 'update', `Sent ${bill.ref} (${fmt(total)} RWF) for approval`);
            return { ref: bill.ref, status: 'pending-approval' as const, approverRole: route[0] };
          }
        }
        await this.book(tx, bill);
        [bill] = await this.update(tx, bill, { status: 'approved' });
        await this.record(bill, 'update', `Approved ${bill.ref} within limit`, { status: ['draft', 'approved'] });
      }
      if (!payFrom) return { ref: bill.ref, status: 'approved' as const };
      const paid = await this.pay(tx, user, bill, payFrom);
      return { ref: bill.ref, status: 'paid' as const, ...paid };
    });
  }

  private async pay(tx: Tx, user: SessionUser, bill: BillRow, accountId: string) {
    const total = billTotal(bill);
    assertCan(user, 'transactions', 'create', { department: bill.departmentId });
    const paid = await this.ledger.moveMoney(tx, {
      accountId,
      amount: total,
      direction: 'out',
      ledgerCode: LEDGER.payable,
      category: bill.ledgerCode,
      departmentId: bill.departmentId,
      partyId: bill.supplierId,
      date: this.clock.today(),
      memo: bill.description,
      source: { type: 'bill', id: bill.id, ref: bill.ref },
      counterparty: bill.supplierName,
      reference: bill.ref,
    });
    await this.update(tx, bill, { status: 'paid', paidAt: this.clock.today(), transactionId: paid.transactionId, scheduledFor: null, payFromAccountId: accountId });
    await this.record(bill, 'update', `Paid ${bill.ref} (${fmt(total)} RWF)`, { status: ['approved', 'paid'] });
    return { reference: paid.ref, total };
  }

  /** One transaction: either every selected bill is handled or none. */
  approveMany(user: SessionUser, ids: string[]) {
    return this.tx.withTx(async () => {
      let approved = 0;
      let sentOn = 0;
      for (const id of [...new Set(ids)].sort()) {
        const r = await this.approve(user, { id });
        if (r.status === 'pending-approval') sentOn++;
        else approved++;
      }
      return { approved, sentOn };
    });
  }

  async onApproved(tx: Tx, subjectId: string) {
    const bill = await this.lock(tx, eq(bills.id, subjectId));
    if (bill.status !== 'pending-approval') throw new AppError('conflict', `${bill.ref} is no longer waiting for approval.`);
    await this.book(tx, bill);
    await this.update(tx, bill, { status: 'approved' });
  }

  /** As in the demo: rejected or sent back returns the bill to review. */
  async onRejected(tx: Tx, subjectId: string, _by: string, reason: string) {
    const bill = await this.lock(tx, eq(bills.id, subjectId));
    await this.update(tx, bill, { status: 'draft', rejectReason: reason });
  }
}
