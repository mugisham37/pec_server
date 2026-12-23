import { Injectable } from '@nestjs/common';
import { and, desc, eq, gte, inArray, lte, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { bills, invoiceLines, invoices, journalEntries, journalLines, ledgerAccounts, monthCloses, transactions } from '../../database/schema/finance.js';
import { requisitions } from '../../database/schema/operations.js';
import { TxService } from '../../database/tx.service.js';
import { addDays, daysBetween, lastPeriods, periodEnd, periodOf } from '../../domain/dates.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { balanceAt, liveAccounts } from '../accounts/accounts.service.js';
import { billTotal } from '../bills/bills.service.js';
import type { drillQuery, overviewQuery, pnlQuery } from '../finance.schemas.js';
import { deptScope } from '../finance.shared.js';
import { LEDGER } from '../ledger/accounts.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { totalsOf } from '../transactions/matching.js';
import { ledgerSums } from './ledger-sums.js';
import { aging, balanceSheet, colOf, pnlByDepartment, profitAndLoss, total, trialBalance } from './statements.js';

@Injectable()
export class ReportsService {
  constructor(
    private readonly tx: TxService,
    private readonly ledger: LedgerService,
    private readonly clock: Clock,
  ) {}

  /** Company-wide statements are not for department managers (they get their own P&L). */
  private companyWide(user: SessionUser) {
    if (user.role === 'department-manager') throw new AppError('forbidden', 'Company statements are for Finance, the CEO and auditors.');
  }

  pnl(user: SessionUser, q: z.output<typeof pnlQuery>) {
    const scope = deptScope(user);
    return this.tx.withTx(async (tx) => ({
      ...pnlByDepartment(await ledgerSums(tx, { from: q.from, to: q.to, departmentId: scope }), await ledgerSums(tx, { from: q.cmpFrom, to: q.cmpTo, departmentId: scope })),
      locked: await this.ledger.isLocked(tx, q.to),
      scope,
    }));
  }

  /** Journal lines behind one P&L cell. */
  drill(user: SessionUser, q: z.output<typeof drillQuery>) {
    const scope = deptScope(user);
    return this.tx.withTx(async (tx) => {
      const [account] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, q.ledgerCode));
      if (!account) return { name: q.ledgerCode, rows: [] };
      const sign = account.type === 'income' ? -1n : 1n;
      const lines = await tx
        .select({
          date: journalEntries.date,
          memo: journalEntries.memo,
          sourceType: journalEntries.sourceType,
          sourceId: journalEntries.sourceId,
          departmentId: journalLines.departmentId,
          debit: journalLines.debit,
          credit: journalLines.credit,
          ref: transactions.ref,
          counterparty: transactions.counterparty,
        })
        .from(journalLines)
        .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
        .leftJoin(transactions, eq(transactions.journalEntryId, journalEntries.id))
        .where(
          and(
            eq(journalLines.ledgerAccountId, account.id),
            gte(journalEntries.date, q.from),
            lte(journalEntries.date, q.to),
            scope ? eq(journalLines.departmentId, scope) : undefined,
          ),
        )
        .orderBy(desc(journalEntries.date), desc(journalEntries.id));
      const rows = lines
        .filter((l) => q.column === 'total' || colOf(l.departmentId) === q.column)
        .map(({ debit, credit, ...l }) => ({ ...l, amount: sign * (debit - credit) }));
      return { name: account.name, rows };
    });
  }

  trialBalance(user: SessionUser, asOf = this.clock.today()) {
    this.companyWide(user);
    return this.tx.withTx(async (tx) => ({ ...trialBalance(await ledgerSums(tx, { to: asOf })), asOf, locked: await this.ledger.isLocked(tx, asOf) }));
  }

  balanceSheet(user: SessionUser, compareAsOf: string, asOf = this.clock.today()) {
    this.companyWide(user);
    return this.tx.withTx(async (tx) => ({
      current: balanceSheet(await ledgerSums(tx, { to: asOf })),
      compare: balanceSheet(await ledgerSums(tx, { to: compareAsOf })),
      locked: await this.ledger.isLocked(tx, asOf),
    }));
  }

  /** Money in and out of the accounts, by month and category. Internal transfers are left out. */
  cashFlow(user: SessionUser, from: string, to: string) {
    this.companyWide(user);
    return this.tx.withTx(async (tx) => {
      const period = sql<string>`to_char(${transactions.date}, 'YYYY-MM')`;
      const rows = await tx
        .select({ period, ledgerCode: transactions.ledgerCode, direction: transactions.direction, amount: sql<string>`sum(${transactions.amount})` })
        .from(transactions)
        .where(and(ne(transactions.status, 'void'), gte(transactions.date, from), lte(transactions.date, to), ne(transactions.ledgerCode, LEDGER.transfer)))
        .groupBy(period, transactions.ledgerCode, transactions.direction)
        .orderBy(period);
      const lines = rows.map((r) => ({ ...r, amount: BigInt(r.amount) }));
      const flow = (d: 'in' | 'out') => total(lines.filter((l) => l.direction === d).map((l) => l.amount));
      let opening = 0n;
      let closing = 0n;
      for (const a of await liveAccounts(tx)) {
        opening += await balanceAt(tx, a, addDays(from, -1));
        closing += await balanceAt(tx, a, to);
      }
      const moneyIn = flow('in');
      const moneyOut = flow('out');
      // `other` = opening balances of accounts added in the range and uneven transfers.
      return { lines, opening, in: moneyIn, out: moneyOut, other: closing - opening - moneyIn + moneyOut, closing };
    });
  }

  private async receivables(tx: Tx, asOf: string, departmentId?: ReturnType<typeof deptScope>) {
    const open = await tx.select().from(invoices).where(and(eq(invoices.status, 'issued'), departmentId ? eq(invoices.departmentId, departmentId) : undefined));
    const lines = open.length ? await tx.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, open.map((i) => i.id))) : [];
    return open.map((i) => ({ ref: i.ref, amount: totalsOf(lines.filter((l) => l.invoiceId === i.id)).total, dueDate: i.dueDate, daysLate: daysBetween(i.dueDate, asOf) }));
  }

  private async payables(tx: Tx, asOf: string, departmentId?: ReturnType<typeof deptScope>) {
    const open = await tx
      .select()
      .from(bills)
      .where(and(inArray(bills.status, ['draft', 'pending-approval', 'approved']), departmentId ? eq(bills.departmentId, departmentId) : undefined));
    return open.map((b) => ({ ref: b.ref, status: b.status, amount: billTotal(b), dueDate: b.dueDate, daysLate: daysBetween(b.dueDate, asOf) }));
  }

  /** Open invoices and approved or waiting bills, by age. shortcut: uses current statuses, so a past `asOf` only re-ages them. */
  aging(user: SessionUser, asOf = this.clock.today()) {
    const scope = deptScope(user);
    return this.tx.withTx(async (tx) => ({
      asOf,
      receivables: aging(await this.receivables(tx, asOf, scope)),
      payables: aging((await this.payables(tx, asOf, scope)).filter((b) => b.status !== 'draft')),
    }));
  }

  overview(user: SessionUser, q: z.output<typeof overviewQuery>) {
    const scope = deptScope(user);
    const today = this.clock.today();
    const to = q.to > today ? today : q.to;
    return this.tx.withTx(async (tx) => {
      const lastMonthEnd = periodEnd(lastPeriods(2, today)[0]);
      const periods = lastPeriods(6, to);
      const rows = [];
      let cashNow = 0n;
      let cashBefore = 0n;
      for (const account of await liveAccounts(tx)) {
        const trend = [];
        for (const p of lastPeriods(6, today)) trend.push(await balanceAt(tx, account, p === periodOf(today) ? today : periodEnd(p)));
        const balance = await balanceAt(tx, account, today);
        cashNow += balance;
        cashBefore += await balanceAt(tx, account, lastMonthEnd);
        rows.push({ account, balance, trend });
      }
      const current = await ledgerSums(tx, { from: q.from, to, departmentId: scope });
      const series = [];
      for (const period of periods) {
        const p = profitAndLoss(await ledgerSums(tx, { from: `${period}-01`, to: periodEnd(period), departmentId: scope }));
        series.push({ period, income: p.income, expenses: p.expenses, net: p.net, partial: period === periodOf(today) });
      }
      const owed = await this.payables(tx, today, scope);
      const week = addDays(today, 7);
      const thisWeek = owed.filter((b) => b.dueDate <= week);
      const due = await this.receivables(tx, today, scope);
      const [receipts] = await tx
        .select({ count: sql<number>`count(*)`.mapWith(Number), amount: sql<string>`coalesce(sum(${requisitions.approvedAmount}), 0)` })
        .from(requisitions)
        .where(and(eq(requisitions.status, 'paid'), scope ? eq(requisitions.departmentId, scope) : undefined));
      const [closed] = await tx.select({ period: sql<string | null>`max(${monthCloses.period})` }).from(monthCloses).where(eq(monthCloses.status, 'locked'));
      return {
        cash: { rows, total: cashNow, deltaVsLastMonth: cashBefore ? Number(cashNow - cashBefore) / Number(cashBefore) : 0 },
        pnl: profitAndLoss(current),
        prev: profitAndLoss(await ledgerSums(tx, { from: q.prevFrom, to: q.prevTo, departmentId: scope })),
        series,
        byDept: (['real-estate', 'events', 'ecommerce'] as const)
          .filter((d) => !scope || d === scope)
          .map((dept) => ({ dept, amount: profitAndLoss(current.filter((s) => s.departmentId === dept)).income })),
        receivables: aging(due),
        overdue: due.filter((i) => i.daysLate > 0).length,
        payables: {
          total: total(owed.map((b) => b.amount)),
          thisWeek: total(thisWeek.map((b) => b.amount)),
          later: total(owed.filter((b) => b.dueDate > week).map((b) => b.amount)),
          countThisWeek: thisWeek.length,
          toReview: owed.filter((b) => b.status === 'draft').length,
        },
        receipts: { count: receipts.count, amount: BigInt(receipts.amount) },
        closedTo: closed.period ?? undefined,
      };
    });
  }
}
