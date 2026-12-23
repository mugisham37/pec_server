import { Injectable } from '@nestjs/common';
import { and, desc, eq, lte, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { bankStatementLines, bills, closeTasks, ledgerAccounts, monthCloses, reconciliations, transactions } from '../../database/schema/finance.js';
import { users } from '../../database/schema/identity.js';
import { requisitions } from '../../database/schema/operations.js';
import { auditEvents } from '../../database/schema/records.js';
import { TxService } from '../../database/tx.service.js';
import { periodEnd, periodOf, periodStart } from '../../domain/dates.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { balanceAt, liveAccounts } from '../accounts/accounts.service.js';
import { checkVersion, fmt, found } from '../finance.shared.js';
import { LEDGER } from '../ledger/accounts.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { ledgerSums } from '../reports/ledger-sums.js';
import { profitAndLoss } from '../reports/statements.js';

/** Tasks a person ticks; the rest are checked from the data. */
export const MANUAL_CLOSE_TASKS = [
  { id: 'petty-cash', section: 'Cash & bank', title: 'Count petty cash' },
  { id: 'accruals', section: 'Adjustments', title: 'Accruals & prepayments' },
  { id: 'inventory', section: 'Adjustments', title: 'Inventory count & valuation' },
  { id: 'vat-paye', section: 'Tax & review', title: 'Prepare VAT & PAYE figures' },
  { id: 'review-pnl', section: 'Tax & review', title: 'Review P&L' },
] as const;

type Status = 'done' | 'in-progress' | 'blocked' | 'not-started';
type TaskView = {
  id: string;
  section: string;
  title: string;
  status: Status;
  auto: boolean;
  detail?: string;
  href?: string;
  refs?: string[];
  ownerId?: string;
  doneAt?: Date;
  /** Manual tasks: send as If-Match when ticking. */
  version?: number;
  children?: { label: string; ok: boolean; detail: string; href: string }[];
};

@Injectable()
export class MonthCloseService {
  constructor(
    private readonly tx: TxService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  private async row(tx: Tx, period: string, lock = false) {
    const query = tx.select().from(monthCloses).where(eq(monthCloses.period, period));
    const [row] = await (lock ? query.for('update') : query);
    return row;
  }

  private async tasks(tx: Tx, period: string): Promise<TaskView[]> {
    const mc = await this.row(tx, period);
    const locked = mc?.status === 'locked';
    const start = periodStart(period);
    const end = periodEnd(period);
    const banks = (await liveAccounts(tx)).filter((a) => a.kind !== 'cash' && a.openingDate <= end);
    const recs = await tx.select().from(reconciliations).where(eq(reconciliations.period, period));
    const lines = await tx.select().from(bankStatementLines).where(sql`${bankStatementLines.date} between ${start} and ${end}`);
    const done = banks.filter((a) => recs.some((r) => r.accountId === a.id && r.status === 'reconciled')).length;
    const drafts = await tx.select({ id: bills.id }).from(bills).where(and(eq(bills.status, 'draft'), lte(bills.billDate, end)));
    const uncategorised = await tx
      .select({ id: transactions.id })
      .from(transactions)
      .where(and(ne(transactions.status, 'void'), eq(transactions.ledgerCode, ''), sql`${transactions.date} between ${start} and ${end}`));
    const unreceipted = await tx
      .select({ ref: requisitions.ref })
      .from(requisitions)
      .where(and(eq(requisitions.status, 'paid'), sql`left(${requisitions.payment}->>'paidAt', 10) <= ${end}`));
    const fixedAssets = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(sql`${ledgerAccounts.type} = 'asset' and ${ledgerAccounts.code} ~ '^1[5-8][0-9]{2}$'`);
    const manual = mc ? await tx.select().from(closeTasks).where(eq(closeTasks.monthCloseId, mc.id)) : [];
    const state = (ok: boolean, otherwise: Status): Status => (locked || ok ? 'done' : otherwise);
    return [
      {
        id: 'reconcile',
        section: 'Cash & bank',
        title: `Reconcile bank & MoMo accounts (${locked ? banks.length : done} of ${banks.length})`,
        status: state(done === banks.length, done || lines.length ? 'in-progress' : 'not-started'),
        auto: true,
        href: '/finance/reconciliation',
        children: banks.map((a) => {
          const own = lines.filter((l) => l.accountId === a.id);
          const ok = locked || recs.some((r) => r.accountId === a.id && r.status === 'reconciled');
          return {
            label: `${a.name} ${a.numberMasked}`,
            ok,
            detail: ok ? 'difference 0' : own.length ? `${own.filter((l) => !l.matchedTransactionId).length} unmatched lines` : 'no statement yet',
            href: `/finance/reconciliation/${a.slug}/${period}`,
          };
        }),
      },
      {
        id: 'bills',
        section: 'Operations',
        title: `Supplier bills entered for ${period}`,
        status: state(!drafts.length, 'in-progress'),
        detail: drafts.length ? `${drafts.length} to review` : undefined,
        auto: true,
        href: '/finance/bills?status=to-review',
      },
      {
        id: 'categorise',
        section: 'Operations',
        title: 'Bank & MoMo lines categorised and matched',
        status: state(!uncategorised.length, 'in-progress'),
        detail: uncategorised.length ? `${uncategorised.length} need a category` : undefined,
        auto: true,
        href: '/finance/transactions?view=needs-category',
      },
      {
        id: 'receipts',
        section: 'Operations',
        title: 'Receipts for paid requisitions',
        status: state(!unreceipted.length, 'blocked'),
        detail: unreceipted.length ? `${unreceipted.length} open` : undefined,
        refs: unreceipted.map((r) => r.ref),
        auto: true,
        href: '/requisitions?scope=all',
      },
      // shortcut: no fixed-asset register; equipment is expensed (5950). Add depreciation when capitalising.
      {
        id: 'depreciation',
        section: 'Adjustments',
        title: 'Depreciation',
        status: state(!fixedAssets.length, 'not-started'),
        detail: fixedAssets.length ? `${fixedAssets.length} fixed-asset accounts to depreciate` : 'No fixed assets on the books · equipment is expensed (5950)',
        auto: true,
      },
      ...MANUAL_CLOSE_TASKS.map((m): TaskView => {
        const entry = manual.find((t) => t.key === m.id);
        return {
          ...m,
          status: state(!!entry?.doneAt, 'not-started'),
          auto: false,
          detail: entry?.doneAt && entry.label !== m.title ? entry.label : undefined,
          ownerId: entry?.doneById ?? undefined,
          doneAt: entry?.doneAt ?? undefined,
          version: entry?.version,
        };
      }),
    ];
  }

  async get(period: string) {
    await this.audit.drain();
    return this.tx.withTx(async (tx) => {
      const mc = await this.row(tx, period);
      const tasks = await this.tasks(tx, period);
      const count = (s: Status) => tasks.filter((t) => t.status === s).length;
      const counts = { done: count('done'), 'in-progress': count('in-progress'), blocked: count('blocked'), 'not-started': count('not-started') };
      const names = new Map((await tx.select({ id: users.id, name: users.name }).from(users)).map((u) => [u.id, u.name]));
      const activity = await tx
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.entityType, 'month-close'), eq(auditEvents.entityRef, period)))
        .orderBy(desc(auditEvents.seq))
        .limit(6);
      const periods = await tx.select({ period: monthCloses.period, status: monthCloses.status }).from(monthCloses).orderBy(monthCloses.period);
      const today = this.clock.today();
      const end = periodEnd(period) > today ? today : periodEnd(period);
      return {
        period,
        mc,
        status: mc?.status ?? 'open',
        locked: mc?.status === 'locked',
        tasks: tasks.map((t) => ({ ...t, ownerName: t.ownerId ? names.get(t.ownerId) : undefined })),
        counts,
        open: tasks.length - counts.done,
        pnl: profitAndLoss(await ledgerSums(tx, { from: periodStart(period), to: end })),
        lockedBy: mc?.lockedById ? names.get(mc.lockedById) : undefined,
        submittedBy: mc?.submittedById ? names.get(mc.submittedById) : undefined,
        periods,
        activity: activity.map((e) => ({ ...e, actor: (e.actorId && names.get(e.actorId)) || 'Someone' })),
      };
    });
  }

  private record(id: string, period: string, summary: string) {
    return this.audit.record({ action: 'update', entity: 'month-close', entityId: id, entityRef: period, summary });
  }

  start(period: string) {
    const { companyId, userId } = CompanyContext.require();
    if (period > periodOf(this.clock.today())) throw new AppError('invalid', 'That month has not started.');
    return this.tx.withTx(async (tx) => {
      const [mc] = await tx.insert(monthCloses).values({ companyId, createdBy: userId, period }).onConflictDoNothing().returning();
      if (!mc) throw new AppError('conflict', "This month's close has already started.");
      await tx.insert(closeTasks).values(MANUAL_CLOSE_TASKS.map((t) => ({ companyId, monthCloseId: mc.id, key: t.id, label: t.title })));
      await this.record(mc.id, period, `Started the ${period} close`);
      return mc;
    });
  }

  private async editable(tx: Tx, period: string) {
    const mc = found(await this.row(tx, period, true), 'Month close');
    if (mc.status === 'locked') throw new AppError('conflict', `${period} is locked. Ask the CEO to reopen it.`);
    return mc;
  }

  private async tick(tx: Tx, monthCloseId: string, key: (typeof MANUAL_CLOSE_TASKS)[number]['id'], done: boolean, label?: string) {
    const task = MANUAL_CLOSE_TASKS.find((t) => t.id === key)!;
    const { companyId, userId } = CompanyContext.require();
    const values = { label: label ?? task.title, doneById: done ? userId : null, doneAt: done ? this.clock.now() : null };
    await tx
      .insert(closeTasks)
      .values({ companyId, monthCloseId, key, ...values })
      .onConflictDoUpdate({ target: [closeTasks.monthCloseId, closeTasks.key], set: { ...values, version: sql`${closeTasks.version} + 1`, updatedAt: new Date() } });
  }

  setTask(period: string, taskId: string, done: boolean, ifMatch?: number) {
    const task = found(MANUAL_CLOSE_TASKS.find((t) => t.id === taskId), 'Task');
    return this.tx.withTx(async (tx) => {
      const mc = await this.editable(tx, period);
      const [entry] = await tx.select().from(closeTasks).where(and(eq(closeTasks.monthCloseId, mc.id), eq(closeTasks.key, task.id)));
      if (entry) checkVersion(entry.version, ifMatch);
      await this.tick(tx, mc.id, task.id, done);
      await this.record(mc.id, period, `${done ? 'Marked' : 'Reopened'} '${task.title}'${done ? ' done' : ''}`);
      return { period, taskId, done };
    });
  }

  /** Ticks the task and posts the shortage or overage to the cash box so the books match the count. */
  countPettyCash(period: string, counted: bigint) {
    const today = this.clock.today();
    const date = periodEnd(period) < today ? periodEnd(period) : today;
    return this.tx.withTx(async (tx) => {
      const mc = await this.editable(tx, period);
      const box = found((await liveAccounts(tx)).find((a) => a.kind === 'cash'), 'Petty cash box');
      await this.ledger.lockAccounts(tx, [box.id]);
      const expected = await balanceAt(tx, box, date);
      const diff = counted - expected;
      const size = diff < 0n ? -diff : diff;
      const note = !diff ? 'matches the books' : `${diff < 0n ? 'short' : 'over'} ${fmt(size)} posted`;
      if (diff) {
        await this.ledger.moveMoney(tx, {
          accountId: box.id,
          amount: size,
          direction: diff > 0n ? 'in' : 'out',
          ledgerCode: diff > 0n ? LEDGER.otherIncome : LEDGER.supplies,
          departmentId: 'admin',
          date,
          memo: `Petty cash count ${diff < 0n ? 'shortage' : 'overage'} – ${period}`,
          source: { type: 'petty-cash', id: mc.id },
          counterparty: box.name,
          reference: `COUNT-${period}`,
          allowOverdraft: true,
        });
      }
      await this.tick(tx, mc.id, 'petty-cash', true, note);
      await this.record(mc.id, period, `Counted petty cash ${fmt(counted)} (books ${fmt(expected)}): ${note}`);
      return { expected, diff, note };
    });
  }

  /** Waits for postings in flight and blocks new ones until commit. */
  private exclusive(tx: Tx, period: string) {
    const { companyId } = CompanyContext.require();
    return tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`period:${companyId}:${period}`}, 0))`);
  }

  /** The finance manager submits for the CEO; the CEO locks. */
  lock(user: SessionUser, period: string) {
    if (user.role !== 'ceo') assertCan(user, 'reconciliation', 'edit');
    return this.tx.withTx(async (tx) => {
      await this.exclusive(tx, period);
      const mc = await this.editable(tx, period);
      const open = (await this.tasks(tx, period)).filter((t) => t.status !== 'done').length;
      if (open) throw new AppError('conflict', `Couldn't lock: ${open} task${open === 1 ? '' : 's'} still open.`);
      if (user.role !== 'ceo') {
        if (mc.status === 'in-review') throw new AppError('conflict', 'Already waiting for the CEO to lock.');
        await tx.update(monthCloses).set({ status: 'in-review', submittedById: user.userId }).where(eq(monthCloses.id, mc.id));
        await this.record(mc.id, period, `Prepared ${period} and sent it to the CEO to lock`);
        return { status: 'in-review' as const };
      }
      await tx.update(monthCloses).set({ status: 'locked', lockedById: user.userId, lockedAt: this.clock.now() }).where(eq(monthCloses.id, mc.id));
      await this.record(mc.id, period, `Locked ${period}`);
      return { status: 'locked' as const };
    });
  }

  reopen(user: SessionUser, period: string, reason: string) {
    if (user.role !== 'ceo') throw new AppError('forbidden', 'Only the CEO can reopen a locked month.');
    return this.tx.withTx(async (tx) => {
      await this.exclusive(tx, period);
      const mc = found(await this.row(tx, period, true), 'Month close');
      if (mc.status !== 'locked') throw new AppError('conflict', `${period} isn't locked.`);
      await tx.update(monthCloses).set({ status: 'open', reopenReason: reason, lockedById: null, lockedAt: null }).where(eq(monthCloses.id, mc.id));
      await this.record(mc.id, period, `Reopened ${period}: ${reason}`);
      return { status: 'open' as const };
    });
  }
}
