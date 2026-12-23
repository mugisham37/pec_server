import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { approvalSteps, attendance, companyProfile, documentLinks, documents, documentTemplates, journalEntries, journalLines, ledgerAccounts, payrollLines, payrollRuns, staffRecords, taxReturns, users } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { latePenaltyEstimate, payrollLine, payrollTotals, type TaxRateVersion } from '../domain/payroll.js';
import { daysBetween, periodEnd } from '../domain/dates.js';
import { CommsService } from '../comms/comms.service.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { PaymentsService } from '../payments/payments.service.js';
import { PdfService } from '../shared/pdf/pdf.service.js';
import { renderHtml } from '../templates/templates.rules.js';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { decrypt } from '../shared/auth/secrets.js';
import { TaxRatesService } from '../org/tax-rates.service.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { Money } from '../shared/money.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { payeFileSchema, payrollLinesSchema, payrollPaySchema } from './compliance.schemas.js';
import { PAYSLIP_TEMPLATE, payrollJournal } from './payroll.rules.js';
import { SALARIES_LEDGER, sourceUuid, TAX_LEDGER } from './tax.rules.js';
import { TaxesService } from './taxes.service.js';

const DEPT_ORDER = ['real-estate', 'events', 'ecommerce', 'finance', 'admin'];

const personName = sql<string>`coalesce(${users.name}, ${staffRecords.name}, '')`;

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
    private readonly payments: PaymentsService,
    private readonly comms: CommsService,
    private readonly config: ConfigService<Env, true>,
    private readonly pdf: PdfService,
  ) {}

  lines(period: string) {
    return this.tx.withTx((tx) => this.calculate(tx, period));
  }

  /** Create or replace lines of one month (also the import path). Refused once the month is posted. */
  saveLines(period: string, input: z.output<typeof payrollLinesSchema>) {
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      await this.assertEditable(tx, period);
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
      await this.assertEditable(tx, line.period);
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

  /* Run: submit → approve → post the journal → pay the net salaries. */

  private async runOf(tx: Tx, period: string, lock = false) {
    const q = tx.select().from(payrollRuns).where(eq(payrollRuns.period, period));
    const [run] = await (lock ? q.for('update') : q);
    return run;
  }

  run(period: string) {
    return this.tx.withTx(async (tx) => {
      const { rows, totals } = await this.calculate(tx, period);
      const paid = await tx.select({ id: payrollLines.id, paidAt: payrollLines.paidAt }).from(payrollLines).where(eq(payrollLines.period, period));
      return { period, run: (await this.runOf(tx, period)) ?? null, totals, rows: rows.map((r) => ({ ...r, paidAt: paid.find((p) => p.id === r.id)?.paidAt ?? null })) };
    });
  }

  submit(user: SessionUser, period: string, note?: string) {
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      await this.assertOpen(tx, period);
      const { rows, totals } = await this.calculate(tx, period);
      if (!rows.length) throw new AppError('invalid', `There are no payroll lines for ${period}.`);
      const run = await this.runOf(tx, period, true);
      if (run && run.status !== 'rejected') throw new AppError('conflict', `${period} payroll is already ${run.status}.`);
      const set = { status: 'pending-approval' as const, gross: BigInt(totals.gross), net: BigInt(totals.net), submittedById: user.userId, approvedById: null, approvedAt: null, note: note ?? null };
      await tx.insert(payrollRuns).values({ companyId, createdBy: user.userId, period, ...set }).onConflictDoUpdate({ target: [payrollRuns.companyId, payrollRuns.period], set });
      await this.audit.record({ action: 'update', entity: 'payroll', entityId: period, entityRef: `Payroll ${period}`, summary: `Sent ${period} payroll for approval · ${totals.net} RWF net`, module: 'taxes' });
      return { status: set.status };
    });
  }

  /** A second person within their limit: never the one who submitted it. */
  decide(user: SessionUser, period: string, approve: boolean, note?: string) {
    if (!approve && !note) throw new AppError('invalid', 'Add a note to reject.');
    return this.tx.withTx(async (tx) => {
      const run = await this.runOf(tx, period, true);
      if (run?.status !== 'pending-approval') throw new AppError('conflict', `${period} payroll is not waiting for approval.`);
      assertCan(user, 'transactions', 'approve', { amount: Money.toNumber(run.net), requesterId: run.submittedById });
      const status = approve ? ('approved' as const) : ('rejected' as const);
      await tx.update(payrollRuns).set({ status, approvedById: user.userId, approvedAt: this.clock.now(), note: note ?? run.note, version: run.version + 1 }).where(eq(payrollRuns.id, run.id));
      await this.audit.record({ action: 'update', entity: 'payroll', entityId: period, entityRef: `Payroll ${period}`, summary: `${approve ? 'Approved' : 'Rejected'} ${period} payroll`, module: 'taxes', reason: note });
      return { status };
    });
  }

  /** The accrual journal. No money moves here: tax returns clear 2100/2400, salary payments clear 2700. */
  post(user: SessionUser, period: string) {
    assertCan(user, 'transactions', 'create');
    return this.tx.withTx(async (tx) => {
      // Serialises two posts of one month.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`payroll:${this.sourceId(period)}`}, 0))`);
      await this.assertOpen(tx, period);
      const run = await this.runOf(tx, period, true);
      if (run?.status !== 'approved') throw new AppError('conflict', `${period} payroll must be approved before it is posted.`);
      const { rows, totals } = await this.calculate(tx, period);
      if (BigInt(totals.gross) !== run.gross || BigInt(totals.net) !== run.net) throw new AppError('conflict', 'Pay or rates changed since approval. Send it for approval again.');
      const today = this.clock.today();
      const date = periodEnd(period) < today ? periodEnd(period) : today;
      const { entryId } = await this.ledger.post(tx, {
        date,
        memo: `Payroll ${period}`,
        source: { type: 'payroll', id: this.sourceId(period), ref: `PAYROLL-${period}` },
        lines: payrollJournal(rows, totals, DEPT_ORDER),
      });
      for (const r of rows) await tx.update(payrollLines).set({ net: BigInt(r.net) }).where(eq(payrollLines.id, r.id));
      await tx.update(payrollRuns).set({ status: 'posted', version: run.version + 1 }).where(eq(payrollRuns.id, run.id));
      await this.audit.record({ action: 'post', entity: 'payroll', entityId: period, entityRef: `Payroll ${period}`, summary: `Posted ${period} payroll · ${totals.gross} RWF gross`, module: 'taxes' });
      return { entryId, gross: BigInt(totals.gross), net: BigInt(totals.net) };
    });
  }

  /** One payout intent per unpaid line, each in its own transaction so one failure doesn't stop the rest. */
  async paySalaries(user: SessionUser, period: string, input: z.output<typeof payrollPaySchema>) {
    const lines = await this.tx.withTx((tx) =>
      tx.select({ id: payrollLines.id, net: payrollLines.net, paidAt: payrollLines.paidAt, name: personName, phoneEnc: sql<string | null>`coalesce(${users.phoneEnc}, ${staffRecords.phoneEnc})` })
        .from(payrollLines)
        .leftJoin(users, eq(users.id, payrollLines.userId))
        .leftJoin(staffRecords, eq(staffRecords.id, payrollLines.staffId))
        .where(eq(payrollLines.period, period)),
    );
    const due = lines.filter((l) => l.net && !l.paidAt && (!input.lineIds || input.lineIds.includes(l.id)));
    if (!due.length) throw new AppError('conflict', 'Nothing is waiting to be paid. Post the run first.');
    const wallet = input.method === 'momo' || input.method === 'airtel';
    const key = this.config.get('PII_KEY', { infer: true });
    const failed: { name: string; error: string }[] = [];
    let sent = 0;
    for (const l of due) {
      try {
        const phone = l.phoneEnc ? decrypt(key, l.phoneEnc) : undefined;
        if (wallet && !phone) throw new AppError('invalid', 'No phone number on file.');
        const intent = await this.payments.createIntent(user, { purpose: 'payout', subject: { type: 'payroll-line', id: l.id }, method: input.method, phone, accountId: input.accountId });
        if (wallet) await this.payments.start(intent.id);
        else await this.payments.recordManual(user, { intentId: intent.id, channel: input.method as 'bank' | 'cash', accountId: input.accountId, reference: input.reference });
        sent++;
      } catch (e) {
        if (!(e instanceof AppError)) throw e;
        failed.push({ name: l.name, error: e.message });
      }
    }
    return { sent, failed };
  }

  /* Payslips */

  private async slip(tx: Tx, period: string, lineId: string) {
    const { rows } = await this.calculate(tx, period);
    const row = rows.find((r) => r.id === lineId);
    if (!row) throw new AppError('not-found', 'Payslip not found.');
    const [company] = await tx.select().from(companyProfile);
    const [template] = await tx.select().from(documentTemplates).where(and(eq(documentTemplates.name, 'Payslip'), eq(documentTemplates.active, true)));
    const data = { company: company?.name ?? '', period, ...row, rssbNumber: row.rssbNumber ?? '-' };
    return { id: row.id, userId: row.userId, name: row.name, net: row.net, html: renderHtml(`Payslip ${period}`, template?.body ?? PAYSLIP_TEMPLATE, data) };
  }

  /** `onlyUser` limits it to that person's own slip. */
  payslip(period: string, lineId: string, onlyUser?: string) {
    return this.tx.withTx(async (tx) => {
      const run = await this.runOf(tx, period);
      const slip = await this.slip(tx, period, lineId);
      if (onlyUser && (slip.userId !== onlyUser || run?.status !== 'posted')) throw new AppError('not-found', 'Payslip not found.');
      return { html: slip.html };
    });
  }

  /** The payslip as a PDF document: made on first ask, then downloaded. `pending` until the worker has printed it. */
  async payslipPdf(period: string, lineId: string, onlyUser?: string) {
    const existing = () =>
      this.tx.withTx(async (tx) => {
        const [doc] = await tx
          .select({ id: documents.id, mime: documents.mime, storageKey: documents.storageKey, name: documents.name })
          .from(documentLinks)
          .innerJoin(documents, eq(documents.id, documentLinks.documentId))
          .where(and(eq(documentLinks.entityType, 'payroll-line'), eq(documentLinks.entityId, lineId)));
        return doc;
      });
    // Also the access check.
    const slip = await this.tx.withTx(async (tx) => {
      const run = await this.runOf(tx, period);
      const s = await this.slip(tx, period, lineId);
      if (run?.status !== 'posted') throw new AppError('conflict', 'Post the run first.');
      if (onlyUser && s.userId !== onlyUser) throw new AppError('not-found', 'Payslip not found.');
      return s;
    });
    let doc = await existing();
    if (!doc) {
      const upload = await this.storage.put(Buffer.from(slip.html), 'text/html');
      await this.tx.withTx(async (tx) => {
        const created = await this.storage.createDocument(tx, upload, { name: `Payslip ${period} ${slip.name} ${lineId.slice(-6)}.html`, folder: 'hr', confidential: true, tags: ['payslip'], link: { entityType: 'payroll-line', entityId: lineId } });
        await this.pdf.queue(tx, created!.id);
      });
      doc = await existing();
    }
    if (doc!.mime !== 'application/pdf') return { status: 'pending' as const };
    return { status: 'ready' as const, url: await this.storage.presignDownload(doc!.storageKey, doc!.name) };
  }

  mySlips(userId: string) {
    return this.tx.withTx(async (tx) => ({
      items: await tx.select({ id: payrollLines.id, period: payrollLines.period, net: payrollLines.net, paidAt: payrollLines.paidAt }).from(payrollLines).where(and(eq(payrollLines.userId, userId), sql`${payrollLines.net} is not null`)).orderBy(desc(payrollLines.period)),
    }));
  }

  sendPayslips(period: string) {
    return this.tx.withTx(async (tx) => {
      if ((await this.runOf(tx, period))?.status !== 'posted') throw new AppError('conflict', 'Post the run first.');
      const { rows } = await this.calculate(tx, period);
      const contacts = await tx.select({ id: users.id, email: users.email, phoneEnc: users.phoneEnc }).from(users).where(inArray(users.id, rows.flatMap((r) => r.userId ?? [])));
      const casual = await tx.select({ id: staffRecords.id, phoneEnc: staffRecords.phoneEnc }).from(staffRecords).where(inArray(staffRecords.id, rows.flatMap((r) => r.staffId ?? [])));
      const key = this.config.get('PII_KEY', { infer: true });
      for (const r of rows) {
        const c = contacts.find((u) => u.id === r.userId);
        const phoneEnc = c?.phoneEnc ?? casual.find((s) => s.id === r.staffId)?.phoneEnc;
        await this.comms.send('payslip.ready', { userId: r.userId ?? undefined, name: r.name, email: c?.email, phone: phoneEnc ? decrypt(key, phoneEnc) : undefined }, { period, net: r.net.toLocaleString('en-US') }, { type: 'payroll-line', id: r.id });
      }
      return { sent: rows.length };
    });
  }

  /**
   * Fills the month from staff records: employees by their monthly pay, casual workers by days attended times their rate.
   * shortcut: casual pay is taxed with the same PAYE/RSSB rules as salaries; add a casual-labour rate if the accountant asks.
   */
  async fromStaff(period: string) {
    const { companyId, userId } = CompanyContext.require();
    const staff = await this.tx.withTx((tx) => tx.select().from(staffRecords).where(and(eq(staffRecords.status, 'active'), sql`${staffRecords.startDate} <= ${periodEnd(period)}`)));
    const employees = staff.filter((s) => s.category === 'employee' && s.userId && s.basic > 0n);
    const days = await this.tx.withTx((tx) =>
      tx
        .select({ staffId: attendance.staffId, n: sql<number>`count(*)`.mapWith(Number) })
        .from(attendance)
        .where(sql`${attendance.day} between ${`${period}-01`} and ${periodEnd(period)}`)
        .groupBy(attendance.staffId),
    );
    const casuals = staff.flatMap((s) => {
      const n = days.find((d) => d.staffId === s.id)?.n;
      return s.category === 'casual' && n && s.dailyRate > 0n ? [{ s, pay: s.dailyRate * BigInt(n) }] : [];
    });
    if (!employees.length && !casuals.length) throw new AppError('invalid', 'Nobody has pay to add: check staff records and attendance.');
    if (employees.length) await this.saveLines(period, { lines: employees.map((s) => ({ userId: s.userId!, basic: s.basic, allowances: s.allowances, departmentId: s.departmentId, rssbNumber: s.rssbNumber ?? undefined })) });
    if (casuals.length)
      await this.tx.withTx(async (tx) => {
        await this.assertEditable(tx, period);
        for (const { s, pay } of casuals) {
          const values = { basic: pay, allowances: 0n, departmentId: s.departmentId, rssbNumber: s.rssbNumber };
          await tx
            .insert(payrollLines)
            .values({ ...values, companyId, createdBy: userId, period, staffId: s.id, userId: s.userId })
            .onConflictDoUpdate({ target: [payrollLines.companyId, payrollLines.period, payrollLines.staffId], set: { ...values, version: sql`${payrollLines.version} + 1` } });
        }
        await this.audit.record({ action: 'update', entity: 'payroll', entityId: period, entityRef: `Payroll ${period}`, summary: `Added ${casuals.length} casual worker(s) to ${period}`, module: 'taxes' });
      });
    return { saved: employees.length + casuals.length };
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

  private async assertEditable(tx: Tx, period: string) {
    await this.assertOpen(tx, period);
    const run = await this.runOf(tx, period);
    if (run && run.status !== 'rejected') throw new AppError('conflict', `${period} payroll is ${run.status}. Reject it before changing lines.`);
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
      .select({ line: payrollLines, name: personName })
      .from(payrollLines)
      .leftJoin(users, eq(users.id, payrollLines.userId))
      .leftJoin(staffRecords, eq(staffRecords.id, payrollLines.staffId))
      .where(eq(payrollLines.period, period))
      .orderBy(asc(personName));
    const rates: TaxRateVersion = await this.rates.at(CompanyContext.require().companyId, `${period}-01`);
    const numbers = stored.map(({ line }) => ({ basic: Money.toNumber(line.basic), allowances: Money.toNumber(line.allowances) }));
    const rows = stored.map(({ line, name }, i) => ({
      id: line.id,
      userId: line.userId,
      staffId: line.staffId,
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
        matches: books.salaries > 0n && books.salaries === BigInt(calc.totals.gross) && books.withheld === BigInt(calc.totals.paye),
      },
    };
  }
}
