import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, getTableColumns, asc, desc, eq, ilike, inArray, isNotNull, isNull, like, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import {
  approvals, bills, companyProfile, documentLinks, documents, invoices, journalEntries, journalLines, ledgerAccounts,
  monthCloses, payrollLines, receipts, reconciliations, suppliers, taxObligations, taxReturns, users, whtCertificates,
} from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { latePenaltyEstimate, lineGross, payrollTotals } from '../domain/payroll.js';
import { netFromGross, withinLimit } from '../domain/rules.js';
import { addDays } from '../domain/dates.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { TaxRatesService } from '../org/tax-rates.service.js';
import { ApprovalHandlerRegistry, type ApprovalSubjectHandler } from '../shared/approvals/handlers.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { Money } from '../shared/money.js';
import { keyset } from '../shared/pagination.js';
import { StorageService, type VerifiedUpload } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { ebmRequestSchema, fileReturnSchema, payReturnSchema, returnsQuery } from './compliance.schemas.js';
import { DEFAULT_OBLIGATIONS, dueDateOf, periodRange, periodsOf, TAX_LABEL, TAX_LEDGER, taxState, textPdf, VAT_INPUT_LEDGER } from './tax.rules.js';

export type TaxReturnRow = typeof taxReturns.$inferSelect;

@Injectable()
export class TaxesService implements OnModuleInit, ApprovalSubjectHandler {
  readonly type = 'tax-return' as const;

  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly ledger: LedgerService,
    private readonly rates: TaxRatesService,
    private readonly registry: ApprovalHandlerRegistry,
  ) {}

  onModuleInit() {
    this.registry.register(this);
  }
  // Paying reads the approval row itself, so a decision changes nothing on the return.
  async onApproved() {}
  async onRejected() {}

  /* ── reads ── */

  list(query: z.output<typeof returnsQuery>) {
    return this.tx.withTx(async (tx) => {
      const k = keyset(query.sort, { dueDate: taxReturns.dueDate, ref: taxReturns.ref, period: taxReturns.period, type: taxReturns.type }, 'dueDate', taxReturns.id, query.cursor);
      const like_ = query.q ? `%${query.q.replace(/[\\%_]/g, '\\$&')}%` : undefined;
      // Everything but the type, so the type tabs can be counted.
      const scope = and(
        query.status ? eq(taxReturns.status, query.status) : undefined,
        query.year ? like(taxReturns.period, `${query.year}%`) : undefined,
        query.dueWithin === undefined ? undefined : and(ne(taxReturns.status, 'paid'), lte(taxReturns.dueDate, addDays(this.clock.today(), query.dueWithin))),
        like_ ? or(ilike(taxReturns.ref, like_), ilike(taxReturns.period, like_), ilike(taxReturns.acknowledgement, like_)) : undefined,
      );
      const rows = await tx
        .select({ ...getTableColumns(taxReturns), cursorKey: k.key })
        .from(taxReturns)
        .where(and(scope, query.type ? inArray(taxReturns.type, query.type) : undefined, k.after))
        .orderBy(...k.orderBy)
        .limit(query.limit + 1);
      const page = k.page(rows, query.limit);
      const items = [];
      for (const r of page.items) items.push(await this.row(tx, r));
      const documents = await this.documentsOf(tx, 'tax-return', page.items.map((r) => r.id));
      // First page only.
      const counts = query.cursor ? undefined : await tx.select({ type: taxReturns.type, count: sql<number>`count(*)::int` }).from(taxReturns).where(scope).groupBy(taxReturns.type);
      return { ...page, items, documents, counts };
    });
  }

  hub() {
    return this.tx.withTx(async (tx) => {
      const today = this.clock.today();
      const rows = await tx.select().from(taxReturns).orderBy(desc(taxReturns.dueDate), asc(taxReturns.ref)).limit(100);
      const items = [];
      for (const r of rows) items.push(await this.row(tx, r));
      const [company] = await tx.select().from(companyProfile);
      const month = today.slice(0, 7);
      const vat = (await this.vatSheet(tx, month)).totals;
      // KPIs cover every open return and this year's payments, not only the 100 rows above.
      const horizon = addDays(today, 30);
      const open = await tx.select().from(taxReturns).where(ne(taxReturns.status, 'paid'));
      let dueAmount = 0n;
      let dueCount = 0;
      let late = 0;
      for (const r of open) {
        if (taxState(r, today) === 'overdue') late++;
        if (r.dueDate > horizon) continue;
        dueCount++;
        dueAmount += (await this.estimate(tx, r)).amount ?? 0n;
      }
      const [paid] = await tx
        .select({ total: sql<string>`coalesce(sum(${taxReturns.filedAmount}), 0)` })
        .from(taxReturns)
        .where(sql`${taxReturns.paidAt} >= ${`${today.slice(0, 4)}-01-01`}`);
      return {
        rows: items,
        documents: await this.documentsOf(tx, 'tax-return', rows.map((r) => r.id)),
        obligations: await this.obligations(tx),
        company,
        vat: { period: month, ...vat },
        kpis: { dueSoon: { amount: dueAmount, count: dueCount }, paidYtd: BigInt(paid.total), late },
      };
    });
  }

  async obligations(tx: Tx) {
    const rows = await tx.select().from(taxObligations).orderBy(asc(taxObligations.type));
    return rows.length ? rows : DEFAULT_OBLIGATIONS;
  }

  /** Creates the year's draft returns from the obligations (idempotent). */
  generateCalendar(year: number) {
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const existing = await tx.select({ type: taxObligations.type }).from(taxObligations);
      const missing = DEFAULT_OBLIGATIONS.filter((o) => !existing.some((e) => e.type === o.type));
      if (missing.length) await tx.insert(taxObligations).values(missing.map((o) => ({ ...o, companyId, createdBy: userId })));
      const values = (await tx.select().from(taxObligations)).flatMap((o) =>
        periodsOf(o.frequency, year).map((period) => ({
          companyId,
          createdBy: userId,
          type: o.type,
          period,
          ref: `TAX-${o.type.toUpperCase()}-${period}`,
          dueDate: dueDateOf(period, o.dueDay),
        })),
      );
      const created = await tx.insert(taxReturns).values(values).onConflictDoNothing().returning({ id: taxReturns.id });
      if (created.length) {
        await this.audit.record({ action: 'create', entity: 'tax-return', entityId: `calendar-${year}`, summary: `Created ${created.length} tax returns for ${year}`, module: 'taxes' });
      }
      return { created: created.length };
    });
  }

  vatReturn(period: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.find(tx, 'vat', period);
      const sheet = await this.vatSheet(tx, period);
      const { start, end, months } = periodRange(period);
      const [y, m] = months[0].split('-').map(Number);
      const prevPeriod = period.includes('Q')
        ? m === 1 ? `${y - 1}-Q4` : `${y}-Q${(m - 1) / 3}`
        : m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
      const issued = await tx
        .select({ ebm: invoices.ebmNumber })
        .from(invoices)
        .where(and(inArray(invoices.status, ['issued', 'paid']), sql`${invoices.issueDate} between ${start} and ${end}`));
      const excluded = await tx
        .select({ id: receipts.id, vendor: receipts.vendor, amount: receipts.amount, date: receipts.date })
        .from(receipts)
        .where(and(isNull(receipts.ebmNumber), ne(receipts.status, 'rejected'), sql`${receipts.date} between ${start} and ${end}`));
      return {
        ...(await this.row(tx, r)),
        sheet: {
          ...sheet,
          excluded: excluded.map((e) => ({ ...e, vat: BigInt(netFromGross(Money.toNumber(e.amount)).vat) })),
        },
        previous: { period: prevPeriod, totals: (await this.vatSheet(tx, prevPeriod)).totals },
        locked: await this.isLocked(tx, months),
        closeStatus: (await tx.select({ status: monthCloses.status }).from(monthCloses).where(eq(monthCloses.period, months[months.length - 1])))[0]?.status ?? 'open',
        reconciled: await this.isReconciled(tx, months),
        company: (await tx.select().from(companyProfile))[0],
        invoices: issued.length,
        invoicesWithoutEbm: issued.filter((i) => !i.ebm).length,
        documents: await this.documentsOf(tx, 'tax-return', [r.id]),
      };
    });
  }

  whtReturn(period: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.find(tx, 'wht', period);
      const lines = await this.whtLines(tx, period);
      const total = lines.reduce((s, l) => s + l.withheld, 0n);
      return {
        taxReturn: r,
        lines,
        total,
        gross: lines.reduce((s, l) => s + l.gross, 0n),
        amount: r.filedAmount ?? total,
        missingTin: lines.filter((l) => !l.tin),
        company: (await tx.select().from(companyProfile))[0],
        documents: await this.documentsOf(tx, 'tax-return', [r.id]),
      };
    });
  }

  /* ── commands ── */

  markVatReady(ref: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.lockByRef(tx, ref);
      if (r.type !== 'vat') throw new AppError('invalid', 'Only VAT returns are marked ready.');
      if (r.status !== 'draft') throw new AppError('conflict', `${this.label(r)} is already ${r.status}.`);
      if (!(await this.isLocked(tx, periodRange(r.period).months))) throw new AppError('conflict', `Lock ${r.period} first so the figures can't change.`);
      const today = this.clock.today();
      await this.update(tx, r, { readyAt: today });
      await this.log(r, 'update', `Marked ${this.label(r)} ready to file`);
      return { ref, readyAt: today };
    });
  }

  async file(user: SessionUser, ref: string, input: z.output<typeof fileReturnSchema>) {
    const today = this.clock.today();
    if (input.filedAt > today) throw new AppError('invalid', "Filed date can't be in the future.");
    if (input.paidNow && !input.accountId) throw new AppError('invalid', 'Pick the account it was paid from.');
    const ack = await this.storage.verifyUpload(input.ackUploadKey);
    return this.tx.withTx(async (tx) => {
      let r = await this.lockByRef(tx, ref);
      if (r.status !== 'draft') throw new AppError('conflict', `${this.label(r)} is already ${r.status}.`);
      const expected = await this.computed(tx, r);
      if (expected !== undefined && expected !== input.amount && !input.note) {
        const gap = expected > input.amount ? expected - input.amount : input.amount - expected;
        throw new AppError('invalid', `Amount differs from the worksheet by ${gap} — add a note.`);
      }
      r = await this.update(tx, r, { status: 'filed', filedAt: input.filedAt, filedAmount: input.amount, acknowledgement: input.reference, ...(input.note && { note: input.note }) });
      await this.attach(tx, ack, r, `RRA acknowledgement – ${this.label(r)}.pdf`);
      if (r.type === 'vat') await this.netInputVat(tx, r);
      if (input.paidNow) r = await this.settle(tx, user, r, input.accountId!);
      await this.log(r, 'file', `Filed ${this.label(r)} (${input.amount} RWF)${input.paidNow ? ' and paid' : ''}`, { status: ['draft', r.status] });
      return r;
    });
  }

  async pay(user: SessionUser, ref: string, input: z.output<typeof payReturnSchema>) {
    const receipt = await this.storage.verifyUpload(input.receiptUploadKey);
    return this.tx.withTx(async (tx) => {
      let r = await this.lockByRef(tx, ref);
      if (r.status !== 'filed') throw new AppError('conflict', r.status === 'paid' ? 'This return is already paid.' : 'File the return before paying it.');
      r = await this.settle(tx, user, r, input.accountId);
      await this.attach(tx, receipt, r, `RRA payment receipt – ${this.label(r)}.pdf`);
      await this.log(r, 'pay', `Paid ${this.label(r)}`, { status: ['filed', 'paid'] });
      return r;
    });
  }

  askSuppliersForEbm(input: z.output<typeof ebmRequestSchema>) {
    return this.tx.withTx(async () => {
      await this.audit.record({
        action: 'update',
        entity: 'tax-return',
        entityId: 'ebm-requests',
        entityRef: 'EBM',
        summary: `Asked ${input.vendors.length} supplier(s) for EBM receipts`,
        diff: { comment: [null, input.message] },
        module: 'taxes',
      });
      return { count: input.vendors.length };
    });
  }

  async issueWhtCertificate(billRef: string) {
    const { companyId, userId } = CompanyContext.require();
    const found = await this.tx.withTx(async (tx) => {
      const [bill] = await tx.select().from(bills).where(z.uuid().safeParse(billRef).success ? eq(bills.id, billRef) : eq(bills.ref, billRef));
      if (!bill) throw new AppError('not-found', 'Bill not found.');
      if (!bill.paidAt || bill.withholding <= 0n) throw new AppError('invalid', 'Nothing was withheld on this payment.');
      const [line] = (await this.whtLines(tx, bill.paidAt.slice(0, 7))).filter((l) => l.id === bill.id);
      const [company] = await tx.select().from(companyProfile);
      return { bill: { ...bill, paidAt: bill.paidAt }, line, company };
    });
    const { bill, line, company } = found;
    if (line.certificateDocumentId) return { id: line.certificateDocumentId, existing: true };
    if (!line.tin) throw new AppError('invalid', `${bill.supplierName} has no TIN — the certificate can't be issued.`);
    const today = this.clock.today();
    const ref = `WHT-${bill.ref}`;
    const pdf = await this.storage.put(
      textPdf([
        `Withholding tax certificate ${ref}`,
        `Withholding agent: ${company?.legalName ?? company?.name ?? ''} (TIN ${company?.tin ?? ''})`,
        `Supplier: ${bill.supplierName} (TIN ${line.tin})`,
        `Bill: ${bill.ref}${bill.supplierRef ? ` / ${bill.supplierRef}` : ''}`,
        `Paid: ${bill.paidAt}`,
        `Amount before tax: ${bill.net} RWF`,
        `Tax withheld: ${bill.withholding} RWF`,
        `Issued: ${today}`,
      ]),
      'application/pdf',
    );
    return this.tx.withTx(async (tx) => {
      // unique(billId) turns a concurrent second issue into a 409.
      await tx.insert(whtCertificates).values({ companyId, createdBy: userId, ref, billId: bill.id, supplierName: bill.supplierName, period: bill.paidAt.slice(0, 7), base: bill.net, amount: bill.withholding, issuedAt: today });
      const doc = await this.storage.createDocument(tx, pdf, { name: `WHT certificate – ${bill.supplierName} – ${bill.ref}.pdf`, folder: 'tax', link: { entityType: 'bill', entityId: bill.id } });
      await this.audit.record({ action: 'create', entity: 'bill', entityId: bill.id, entityRef: bill.ref, summary: `Issued WHT certificate to ${bill.supplierName} (${bill.withholding} RWF)`, module: 'taxes' });
      return { id: doc.id, existing: false };
    });
  }

  /* ── shared with payroll ── */

  async find(tx: Tx, type: TaxReturnRow['type'], period: string, lock = false): Promise<TaxReturnRow> {
    const q = tx.select().from(taxReturns).where(and(eq(taxReturns.type, type), eq(taxReturns.period, period)));
    const [r] = await (lock ? q.for('update') : q);
    if (!r) throw new AppError('not-found', `${TAX_LABEL[type]} return for ${period} not found.`);
    return r;
  }

  private async lockByRef(tx: Tx, ref: string): Promise<TaxReturnRow> {
    const [r] = await tx.select().from(taxReturns).where(z.uuid().safeParse(ref).success ? eq(taxReturns.id, ref) : eq(taxReturns.ref, ref)).for('update');
    if (!r) throw new AppError('not-found', 'Tax return not found.');
    return r;
  }

  async update(tx: Tx, r: TaxReturnRow, set: Partial<typeof taxReturns.$inferInsert>): Promise<TaxReturnRow> {
    const [row] = await tx.update(taxReturns).set({ ...set, version: r.version + 1 }).where(eq(taxReturns.id, r.id)).returning();
    return row;
  }

  /** Latest approval round of a return. */
  async approvalOf(tx: Tx, subjectId: string) {
    const [a] = await tx
      .select()
      .from(approvals)
      .where(and(eq(approvals.subjectType, 'tax-return'), eq(approvals.subjectId, subjectId), ne(approvals.status, 'skipped')))
      .orderBy(desc(approvals.id))
      .limit(1);
    return a;
  }

  canPayDirect(user: SessionUser, amount: bigint) {
    return (user.role === 'finance-manager' || user.role === 'ceo') && withinLimit(user.role, Money.toNumber(amount), user.approvalLimit ?? undefined);
  }

  /** PAYE and RSSB share one approval (on the PAYE return) covering both amounts. */
  async assertPayrollPayable(tx: Tx, user: SessionUser, period: string) {
    const paye = await this.find(tx, 'paye', period);
    const rssb = await this.find(tx, 'rssb', period);
    const amount = (paye.filedAmount ?? 0n) + (rssb.filedAmount ?? 0n);
    if (this.canPayDirect(user, amount)) return;
    const approval = await this.approvalOf(tx, paye.id);
    if (approval?.status === 'approved' && approval.amount >= amount) return;
    throw new AppError('forbidden', approval?.status === 'pending' ? 'This payment is still waiting for approval.' : 'This is above your limit. Send it for approval.');
  }

  /** Books the payment of a filed return and marks it paid. The ledger refuses overdrafts and locked months. */
  async settle(tx: Tx, user: SessionUser, r: TaxReturnRow, accountId: string): Promise<TaxReturnRow> {
    if (r.type === 'paye' || r.type === 'rssb') await this.assertPayrollPayable(tx, user, r.period);
    const today = this.clock.today();
    const amount = r.filedAmount ?? 0n;
    let transactionId: string | undefined;
    if (amount > 0n) {
      ({ transactionId } = await this.ledger.moveMoney(tx, {
        accountId,
        amount,
        direction: 'out',
        ledgerCode: TAX_LEDGER[r.type],
        date: today,
        memo: `${this.label(r)} payment`,
        source: { type: 'tax-return', id: r.id, ref: r.acknowledgement ?? r.ref },
        counterparty: r.type === 'rssb' ? 'RSSB' : 'Rwanda Revenue Authority',
      }));
    }
    return this.update(tx, r, { status: 'paid', paidAt: today, transactionId });
  }

  /** At filing, input VAT is netted off the VAT payable account so that paying the return clears it. */
  private async netInputVat(tx: Tx, r: TaxReturnRow) {
    const { totals } = await this.vatSheet(tx, r.period);
    const offset = totals.input < totals.output ? totals.input : totals.output;
    if (offset <= 0n) return;
    await this.ledger.post(tx, {
      date: this.clock.today(),
      memo: `${this.label(r)} input VAT offset`,
      source: { type: 'tax-return', id: r.id, ref: r.ref },
      lines: [
        { account: TAX_LEDGER.vat, debit: offset },
        { account: VAT_INPUT_LEDGER, credit: offset },
      ],
    });
  }

  attach(tx: Tx, upload: VerifiedUpload, r: TaxReturnRow, name: string) {
    return this.storage.createDocument(tx, upload, { name, folder: 'tax', link: { entityType: 'tax-return', entityId: r.id } });
  }

  documentsOf(tx: Tx, entityType: string, ids: string[]) {
    return tx
      .select({ id: documents.id, name: documents.name, createdAt: documents.createdAt, uploadedAt: documents.uploadedAt, sizeBytes: documents.sizeBytes, docVersion: documents.docVersion, locked: documents.locked, uploaderName: users.name, entityId: documentLinks.entityId })
      .from(documentLinks)
      .innerJoin(documents, eq(documents.id, documentLinks.documentId))
      .leftJoin(users, eq(users.id, documents.uploaderId))
      .where(and(eq(documentLinks.entityType, entityType), inArray(documentLinks.entityId, ids)));
  }

  async isLocked(tx: Tx, months: string[]) {
    const rows = await tx.select({ period: monthCloses.period }).from(monthCloses).where(and(inArray(monthCloses.period, months), eq(monthCloses.status, 'locked')));
    return rows.length === months.length;
  }

  private async isReconciled(tx: Tx, months: string[]) {
    const rows = await tx.select({ status: reconciliations.status }).from(reconciliations).where(inArray(reconciliations.period, months));
    return rows.length > 0 && rows.every((r) => r.status === 'reconciled');
  }

  log(r: TaxReturnRow, action: 'update' | 'file' | 'pay', summary: string, diff?: Record<string, [unknown, unknown]>) {
    return this.audit.record({ action, entity: 'tax-return', entityId: r.id, entityRef: r.ref, summary, diff, module: 'taxes' });
  }

  label(r: Pick<TaxReturnRow, 'type' | 'period'>) {
    return `${TAX_LABEL[r.type]} ${r.period}`;
  }

  /* ── computation ── */

  /** What the records say the return is worth; undefined when nothing computes it (CIT, no payroll). */
  private async computed(tx: Tx, r: TaxReturnRow): Promise<bigint | undefined> {
    if (r.type === 'vat') return (await this.vatSheet(tx, r.period)).totals.payable;
    if (r.type === 'wht') {
      const lines = (await Promise.all(periodRange(r.period).months.map((m) => this.whtLines(tx, m)))).flat();
      return lines.reduce((s, l) => s + l.withheld, 0n);
    }
    if (r.type !== 'paye' && r.type !== 'rssb') return undefined;
    const lines = await tx.select().from(payrollLines).where(eq(payrollLines.period, r.period));
    if (!lines.length) return undefined;
    const rates = await this.rates.at(CompanyContext.require().companyId, `${r.period}-01`);
    const totals = payrollTotals(lines.map((l) => ({ basic: Money.toNumber(l.basic), allowances: Money.toNumber(l.allowances) })), rates);
    return BigInt(r.type === 'paye' ? totals.paye : totals.rssbTotal);
  }

  /** Filed amount, else computed, else the last filed return of the type (flagged as an estimate). */
  private async estimate(tx: Tx, r: TaxReturnRow): Promise<{ amount: bigint | undefined; estimate: boolean; expected: bigint | undefined }> {
    const exact = r.filedAmount ?? (await this.computed(tx, r));
    if (exact !== undefined) return { amount: exact, estimate: r.status === 'draft', expected: exact };
    const [prev] = await tx
      .select({ amount: taxReturns.filedAmount })
      .from(taxReturns)
      .where(and(eq(taxReturns.type, r.type), isNotNull(taxReturns.filedAmount), sql`${taxReturns.dueDate} < ${r.dueDate}`))
      .orderBy(desc(taxReturns.dueDate))
      .limit(1);
    return { amount: prev?.amount ?? undefined, estimate: true, expected: undefined };
  }

  private async row(tx: Tx, r: TaxReturnRow) {
    const today = this.clock.today();
    const { amount, estimate, expected } = await this.estimate(tx, r);
    let penaltyEstimate = 0n;
    if (r.status !== 'paid' && r.dueDate < today && amount && amount > 0n) {
      const rates = await this.rates.at(CompanyContext.require().companyId, r.dueDate);
      penaltyEstimate = BigInt(latePenaltyEstimate(Money.toNumber(amount), r.dueDate, today, rates));
    }
    return { taxReturn: r, label: this.label(r), state: taxState(r, today), amount: amount ?? null, expected: expected ?? null, estimate, penaltyEstimate };
  }

  /** VAT from the ledger: output = credits on 2200, input = debits on 1200. Return payments excluded; reversals net out. */
  private async vatSheet(tx: Tx, period: string) {
    const { start, end } = periodRange(period);
    const rows = await tx
      .select({
        entryId: journalEntries.id,
        date: journalEntries.date,
        memo: journalEntries.memo,
        sourceType: journalEntries.sourceType,
        sourceId: journalEntries.sourceId,
        code: ledgerAccounts.code,
        debit: journalLines.debit,
        credit: journalLines.credit,
      })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.ledgerAccountId))
      .where(
        and(
          inArray(ledgerAccounts.code, [TAX_LEDGER.vat, VAT_INPUT_LEDGER]),
          sql`${journalEntries.date} between ${start} and ${end}`,
          sql`${journalEntries.sourceType} is distinct from 'tax-return'`,
        ),
      )
      .orderBy(asc(journalEntries.date));
    // Taxable base: the income (output) or expense (input) lines of the same journal entry.
    const bases = rows.length
      ? await tx
          .select({
            entryId: journalLines.entryId,
            income: sql<string>`coalesce(sum(${journalLines.credit} - ${journalLines.debit}) filter (where ${ledgerAccounts.type} = 'income'), 0)`,
            expense: sql<string>`coalesce(sum(${journalLines.debit} - ${journalLines.credit}) filter (where ${ledgerAccounts.type} = 'expense'), 0)`,
          })
          .from(journalLines)
          .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.ledgerAccountId))
          .where(inArray(journalLines.entryId, rows.map((r) => r.entryId)))
          .groupBy(journalLines.entryId)
      : [];
    const side = (code: string) =>
      rows
        .filter((r) => r.code === code)
        .map(({ code: _code, debit, credit, ...row }) => {
          const b = bases.find((x) => x.entryId === row.entryId);
          const output = code === TAX_LEDGER.vat;
          return { ...row, vat: output ? credit - debit : debit - credit, base: BigInt((output ? b?.income : b?.expense) ?? '0') };
        });
    const output = side(TAX_LEDGER.vat);
    const input = side(VAT_INPUT_LEDGER);
    const sum = (ls: typeof output) => ls.reduce((s, l) => s + l.vat, 0n);
    return { output, input, totals: { output: sum(output), input: sum(input), payable: sum(output) - sum(input) } };
  }

  /** Supplier payments of a month with tax withheld. */
  private async whtLines(tx: Tx, month: string) {
    const { start, end } = periodRange(month);
    const rows = await tx
      .select()
      .from(bills)
      .where(and(sql`${bills.withholding} > 0`, sql`${bills.paidAt} between ${start} and ${end}`))
      .orderBy(asc(bills.paidAt));
    if (!rows.length) return [];
    const names = rows.map((b) => b.supplierName);
    const vendors = await tx
      .select({ id: suppliers.id, name: suppliers.name, tin: suppliers.tin })
      .from(suppliers)
      .where(or(inArray(suppliers.id, rows.flatMap((b) => (b.supplierId ? [b.supplierId] : []))), inArray(suppliers.name, names)));
    const certificates = (await this.documentsOf(tx, 'bill', rows.map((b) => b.id))).filter((d) => d.name.startsWith('WHT certificate'));
    return rows.map((b) => ({
      id: b.id,
      billRef: b.ref,
      supplier: b.supplierName,
      tin: vendors.find((s) => (b.supplierId ? s.id === b.supplierId : s.name === b.supplierName))?.tin || null,
      invoiceRef: b.supplierRef,
      gross: b.net,
      withheld: b.withholding,
      rate: b.net ? Math.round((Number(b.withholding) / Number(b.net)) * 100) / 100 : 0,
      paidAt: b.paidAt!,
      certificateDocumentId: certificates.find((d) => d.entityId === b.id)?.id ?? null,
    }));
  }
}
