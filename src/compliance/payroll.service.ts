import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { approvalSteps, companyProfile, journalEntries, journalLines, ledgerAccounts, payrollLines, taxReturns, users } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { latePenaltyEstimate, payrollLine, payrollTotals, type TaxRateVersion } from '../domain/payroll.js';
import { daysBetween, periodEnd } from '../domain/dates.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { TaxRatesService } from '../org/tax-rates.service.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { Money } from '../shared/money.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { payeFileSchema, payrollLinesSchema } from './compliance.schemas.js';
import { SALARIES_LEDGER, sourceUuid, TAX_LEDGER } from './tax.rules.js';
import { TaxesService } from './taxes.service.js';

const DEPT_ORDER = ['real-estate', 'events', 'ecommerce', 'finance', 'admin'];

/** S61: payroll lines, the month's PAYE + RSSB return, posting, filing and payment. */
@Injectable()
export class PayrollService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly ledger: LedgerService,
    private readonly rates: TaxRatesService,
    private readonly approvals: ApprovalsService,
    private readonly taxes: TaxesService,
  ) {}

  lines(period: string) {
    return this.tx.withTx((tx) => this.calculate(tx, period));
  }

  /** Create or replace lines of one month (also the import path). Refused once the month is posted. */
  saveLines(period: string, input: z.output<typeof payrollLinesSchema>) {
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      await this.assertOpen(tx, period);
      const ids = input.lines.map((l) => l.userId);
      if (new Set(ids).size !== ids.length) throw new AppError('invalid', 'An employee appears twice.');
      const people = await tx.select({ id: users.id, departmentId: users.departmentId }).from(users).where(inArray(users.id, ids));
      for (const line of input.lines) {
        const person = people.find((p) => p.id === line.userId);
        if (!person) throw new AppError('not-found', 'Employee not found.');
        const departmentId = line.departmentId ?? person.departmentId;
        if (!departmentId) throw new AppError('invalid', 'Pick a department for every employee.');
        const values = { basic: line.basic, allowances: line.allowances, departmentId, ...(line.rssbNumber && { rssbNumber: line.rssbNumber }) };
        await tx
          .insert(payrollLines)
          .values({ ...values, companyId, createdBy: userId, period, userId: line.userId })
          .onConflictDoUpdate({ target: [payrollLines.companyId, payrollLines.period, payrollLines.userId], set: { ...values, version: sql`${payrollLines.version} + 1` } });
      }
      await this.audit.record({ action: 'update', entity: 'payroll', entityId: period, entityRef: `Payroll ${period}`, summary: `Saved ${ids.length} payroll line(s) for ${period}`, module: 'taxes' });
      return { saved: ids.length };
    });
  }

  removeLine(id: string) {
    return this.tx.withTx(async (tx) => {
      const [line] = await tx.select().from(payrollLines).where(eq(payrollLines.id, id)).for('update');
      if (!line) throw new AppError('not-found', 'Payroll line not found.');
      await this.assertOpen(tx, line.period);
      await tx.delete(payrollLines).where(eq(payrollLines.id, id));
      await this.audit.record({ action: 'delete', entity: 'payroll', entityId: line.period, entityRef: `Payroll ${line.period}`, summary: `Removed a payroll line for ${line.period}`, module: 'taxes' });
    });
  }

  setRssb(userId: string, rssbNumber: string) {
    return this.tx.withTx(async (tx) => {
      const [person] = await tx.select({ name: users.name }).from(users).where(eq(users.id, userId));
      if (!person) throw new AppError('not-found', 'Employee not found.');
      await tx.update(payrollLines).set({ rssbNumber }).where(eq(payrollLines.userId, userId));
      await this.audit.record({ action: 'update', entity: 'payroll', entityId: userId, entityRef: person.name, summary: `Added RSSB number for ${person.name}`, module: 'taxes' });
    });
  }

  view(user: SessionUser, period: string) {
    return this.tx.withTx(async (tx) => {
      const v = await this.summary(tx, period);
      const ids = [v.paye.id, v.rssb.id];
      return {
        ...v,
        company: (await tx.select().from(companyProfile))[0],
        versions: await this.rates.list(),
        steps: await this.approvalSteps(tx, v.paye.id),
        previous: (
          await tx
            .select({ period: taxReturns.period, filedAt: taxReturns.filedAt, ack: taxReturns.acknowledgement })
            .from(taxReturns)
            .where(and(eq(taxReturns.type, 'paye'), sql`${taxReturns.period} < ${period}`, sql`${taxReturns.filedAt} is not null`))
            .orderBy(desc(taxReturns.period))
            .limit(1)
        )[0] ?? null,
        payments: [v.paye, v.rssb]
          .filter((r) => r.status === 'paid')
          .map((r) => ({ id: r.id, ref: r.ref, type: r.type, date: r.paidAt, amount: r.filedAmount ?? 0n })),
        canPayDirect: this.taxes.canPayDirect(user, v.amount),
        documents: await this.taxes.documentsOf(tx, 'tax-return', ids),
        approval: (await this.taxes.approvalOf(tx, v.paye.id)) ?? null,
      };
    });
  }

  private async approvalSteps(tx: Tx, subjectId: string) {
    const approval = await this.taxes.approvalOf(tx, subjectId);
    if (!approval) return [];
    return tx
      .select({ id: approvalSteps.id, step: approvalSteps.step, approverRole: approvalSteps.approverRole, decision: approvalSteps.decision, comment: approvalSteps.comment, approverName: users.name })
      .from(approvalSteps)
      .leftJoin(users, eq(users.id, approvalSteps.approverId))
      .where(eq(approvalSteps.approvalId, approval.id))
      .orderBy(asc(approvalSteps.step));
  }

  /** Salary expense per department out of the pay account; PAYE + employee RSSB withheld back in. */
  post(user: SessionUser, period: string, accountId: string) {
    assertCan(user, 'transactions', 'create');
    return this.tx.withTx(async (tx) => {
      const { rows, totals } = await this.calculate(tx, period);
      if (!rows.length) throw new AppError('invalid', `There are no payroll lines for ${period}.`);
      // Serialises two posts of one month.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`payroll:${this.sourceId(period)}`}, 0))`);
      await this.assertOpen(tx, period);
      const today = this.clock.today();
      const date = periodEnd(period) < today ? periodEnd(period) : today;
      const source = { type: 'payroll', id: this.sourceId(period), ref: `PAYROLL-${period}` };
      const common = { accountId, date, source, counterparty: 'Staff payroll' };
      // Withholdings first, so the account never dips below zero while salaries go out gross.
      await this.ledger.moveMoney(tx, { ...common, amount: BigInt(totals.paye + totals.rssbEmployee), direction: 'in', ledgerCode: TAX_LEDGER.paye, memo: `PAYE and RSSB withheld ${period}` });
      for (const department of DEPT_ORDER) {
        const gross = rows.filter((r) => r.departmentId === department).reduce((s, r) => s + r.gross, 0);
        if (gross > 0) await this.ledger.moveMoney(tx, { ...common, amount: BigInt(gross), direction: 'out', ledgerCode: SALARIES_LEDGER, departmentId: department, memo: `Salaries ${period} · ${department}` });
      }
      // Move the employee RSSB share to its own payable and accrue the employer share, so both returns clear.
      const employee = BigInt(totals.rssbEmployee);
      const employer = BigInt(totals.rssbTotal - totals.rssbEmployee);
      await this.ledger.post(tx, {
        date,
        memo: `RSSB contributions ${period}`,
        source: { type: 'payroll-accrual', id: sourceUuid(source.id, 'accrual'), ref: source.ref },
        lines: [
          { account: TAX_LEDGER.paye, debit: employee },
          { account: SALARIES_LEDGER, debit: employer },
          { account: TAX_LEDGER.rssb, credit: employee + employer },
        ],
      });
      await this.audit.record({ action: 'post', entity: 'payroll', entityId: period, entityRef: `Payroll ${period}`, summary: `Posted ${period} payroll · ${totals.gross} RWF gross`, module: 'taxes' });
      return { gross: BigInt(totals.gross), net: BigInt(totals.net) };
    });
  }

  sendForApproval(user: SessionUser, period: string, note?: string) {
    return this.tx.withTx(async (tx) => {
      const paye = await this.taxes.find(tx, 'paye', period, true);
      const v = await this.summary(tx, period);
      if (v.status === 'paid') throw new AppError('conflict', `PAYE & RSSB ${period} is already paid.`);
      if (!v.books.matches) throw new AppError('conflict', `Post ${period} payroll first so the return matches the books.`);
      const current = await this.taxes.approvalOf(tx, paye.id);
      if (current?.status === 'pending') throw new AppError('conflict', 'This payment is already waiting for approval.');
      if (current?.status === 'approved' && current.amount >= v.amount) throw new AppError('conflict', 'This payment is already approved.');
      const { route } = await this.approvals.submit(tx, {
        subjectType: 'tax-return',
        subjectId: paye.id,
        subjectRef: paye.ref,
        title: `PAYE & RSSB ${period} payment`,
        amount: v.amount,
        departmentId: 'finance',
        requesterId: user.userId,
      });
      if (!route.length) throw new AppError('invalid', 'No approver is set up for tax payments.');
      await this.taxes.log(paye, 'update', `Sent PAYE & RSSB ${period} payment (${v.amount} RWF) for approval${note ? `: ${note}` : ''}`);
      return { route };
    });
  }

  /** Files PAYE and RSSB together, amounts frozen from the worksheet. */
  async file(period: string, input: z.output<typeof payeFileSchema>) {
    if (input.filedAt > this.clock.today()) throw new AppError('invalid', "Filed date can't be in the future.");
    const ack = await this.storage.verifyUpload(input.ackUploadKey);
    return this.tx.withTx(async (tx) => {
      const paye = await this.taxes.find(tx, 'paye', period, true);
      const rssb = await this.taxes.find(tx, 'rssb', period, true);
      if (paye.status !== 'draft' || rssb.status !== 'draft') throw new AppError('conflict', `PAYE & RSSB ${period} is already filed.`);
      const { rows, totals } = await this.calculate(tx, period);
      if (!rows.length) throw new AppError('invalid', 'There are no employees on this return.');
      const set = { status: 'filed' as const, filedAt: input.filedAt, acknowledgement: input.reference };
      await this.taxes.update(tx, paye, { ...set, filedAmount: BigInt(totals.paye) });
      await this.taxes.update(tx, rssb, { ...set, filedAmount: BigInt(totals.rssbTotal) });
      await this.taxes.attach(tx, ack, paye, `RRA acknowledgement – PAYE & RSSB ${period}.pdf`);
      await this.taxes.log(paye, 'file', `Filed PAYE & RSSB ${period} · ref ${input.reference} (PAYE ${totals.paye} + RSSB ${totals.rssbTotal} RWF)`, { status: ['draft', 'filed'] });
      return { reference: input.reference };
    });
  }

  /** RRA (PAYE) and RSSB as two payments from one account. */
  pay(user: SessionUser, period: string, accountId: string) {
    return this.tx.withTx(async (tx) => {
      const returns = [await this.taxes.find(tx, 'paye', period, true), await this.taxes.find(tx, 'rssb', period, true)];
      if (returns.every((r) => r.status === 'paid')) throw new AppError('conflict', `PAYE & RSSB ${period} is already paid.`);
      if (returns.some((r) => r.status === 'draft')) throw new AppError('conflict', 'File the return before paying it.');
      const unpaid = returns.filter((r) => r.status !== 'paid');
      const amount = unpaid.reduce((s, r) => s + (r.filedAmount ?? 0n), 0n);
      for (const r of unpaid) await this.taxes.settle(tx, user, r, accountId);
      await this.taxes.log(returns[0], 'pay', `Paid PAYE & RSSB ${period} · ${amount} RWF to RRA and RSSB`, { status: ['filed', 'paid'] });
      return { amount };
    });
  }

  private sourceId(period: string) {
    return sourceUuid(CompanyContext.require().companyId, 'payroll', period);
  }

  private async assertOpen(tx: Tx, period: string) {
    if ((await this.books(tx, period)).salaries > 0n) throw new AppError('conflict', `${period} payroll is already posted.`);
    const filed = await tx
      .select({ id: taxReturns.id })
      .from(taxReturns)
      .where(and(eq(taxReturns.period, period), inArray(taxReturns.type, ['paye', 'rssb']), sql`${taxReturns.status} <> 'draft'`));
    if (filed.length) throw new AppError('conflict', `PAYE & RSSB ${period} is already filed.`);
  }

  private async calculate(tx: Tx, period: string) {
    const stored = await tx
      .select({ line: payrollLines, name: users.name })
      .from(payrollLines)
      .innerJoin(users, eq(users.id, payrollLines.userId))
      .where(eq(payrollLines.period, period))
      .orderBy(asc(users.name));
    const rates: TaxRateVersion = await this.rates.at(CompanyContext.require().companyId, `${period}-01`);
    const numbers = stored.map(({ line }) => ({ basic: Money.toNumber(line.basic), allowances: Money.toNumber(line.allowances) }));
    const rows = stored.map(({ line, name }, i) => ({
      id: line.id,
      userId: line.userId,
      name,
      departmentId: line.departmentId,
      rssbNumber: line.rssbNumber,
      ...payrollLine(numbers[i].basic + numbers[i].allowances, rates),
    }));
    return { rates, rows, totals: payrollTotals(numbers, rates) };
  }

  /** Salaries posted for the month and what was withheld, from the journal (reversals net out). */
  private async books(tx: Tx, period: string) {
    const rows = await tx
      .select({ code: ledgerAccounts.code, net: sql<string>`coalesce(sum(${journalLines.debit} - ${journalLines.credit}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.ledgerAccountId))
      .where(
        // A reversal carries the same source, so it nets out.
        and(eq(journalEntries.sourceId, this.sourceId(period)), inArray(ledgerAccounts.code, [SALARIES_LEDGER, TAX_LEDGER.paye])),
      )
      .groupBy(ledgerAccounts.code);
    const of = (code: string) => BigInt(rows.find((r) => r.code === code)?.net ?? '0');
    return { salaries: of(SALARIES_LEDGER), withheld: -of(TAX_LEDGER.paye) };
  }

  private async summary(tx: Tx, period: string) {
    const calc = await this.calculate(tx, period);
    const paye = await this.taxes.find(tx, 'paye', period);
    const rssb = await this.taxes.find(tx, 'rssb', period);
    const payeAmount = paye.filedAmount ?? BigInt(calc.totals.paye);
    const rssbAmount = rssb.filedAmount ?? BigInt(calc.totals.rssbTotal);
    const amount = payeAmount + rssbAmount;
    const today = this.clock.today();
    const open = paye.status !== 'paid';
    const books = await this.books(tx, period);
    const status: 'draft' | 'filed' | 'paid' =
      paye.status === 'paid' && rssb.status === 'paid' ? 'paid' : paye.status === 'draft' || rssb.status === 'draft' ? 'draft' : 'filed';
    return {
      period,
      ...calc,
      paye,
      rssb,
      status,
      payeAmount,
      rssbAmount,
      amount,
      dueDate: paye.dueDate,
      lateDays: open && paye.dueDate < today ? daysBetween(paye.dueDate, today) : 0,
      penaltyEstimate: BigInt(open ? latePenaltyEstimate(Money.toNumber(amount), paye.dueDate, today, calc.rates) : 0),
      missingRssb: calc.rows.filter((r) => !r.rssbNumber),
      books: {
        posted: books.salaries > 0n,
        ...books,
        matches: books.salaries > 0n && books.salaries === BigInt(calc.totals.gross) && books.withheld === BigInt(calc.totals.paye + calc.totals.rssbEmployee),
      },
    };
  }
}
