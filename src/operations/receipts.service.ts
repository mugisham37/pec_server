import { checkVersion } from '../finance/finance.shared.js';
import { Injectable } from '@nestjs/common';
import { and, eq, ne } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { receipts, requisitions } from '../database/schema/operations.js';
import { users } from '../database/schema/identity.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { EbmAdapter, OcrAdapter, TinLookupAdapter } from '../shared/adapters/adapters.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { StorageService, type VerifiedUpload } from '../shared/storage/storage.service.js';
import { isFinance } from './access.js';
import type { CashReturn, ReceiptBatch, ReceiptInputBody, TopUp } from './operations.schemas.js';
import { paidDate, RequisitionsRepository, toResponse, type ReceiptRow, type Requisition } from './requisitions.repository.js';
import { EBM_RE, receiptsView, reconcileView, rwf, RECEIPTS_DUE_DAYS, requisitionTotal, suggestLine, TIN_RE, validateReceipt, type Reconcile } from './rules.js';
import { addDays } from '../domain/dates.js';

const toReceipt = ({ companyId: _c, ...x }: ReceiptRow) => x;
const href = (r: Requisition) => `/requisitions/${r.ref}`;
const cleanEbm = (s?: string) => s?.trim().toUpperCase() || undefined;
const isDuplicate = (e: unknown): boolean =>
  !!e && typeof e === 'object' && ((e as { code?: string }).code === '23505' || isDuplicate((e as { cause?: unknown }).cause));

/** Receipts after payment: the requester's capture (S64) and Finance's reconciliation (S35). */
@Injectable()
export class ReceiptsService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly repo: RequisitionsRepository,
    private readonly ledger: LedgerService,
    private readonly storage: StorageService,
    private readonly ocr: OcrAdapter,
    private readonly tins: TinLookupAdapter,
    private readonly ebm: EbmAdapter,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  // ── Requester ───────────────────────────────────────────────────────────
  view(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref });
      if (r.requesterId !== user.userId && !isFinance(user) && user.role !== 'auditor') throw new AppError('forbidden', "You can't see receipts for this request.");
      const all = await this.repo.receipts(tx, r.id);
      const paid = paidDate(r);
      return {
        requisition: toResponse(r),
        ...receiptsView(r.items, all.map(toReceipt), this.returned(r)),
        due: paid && addDays(paid, RECEIPTS_DUE_DAYS),
        paidAt: paid,
      };
    });
  }

  async presign(user: SessionUser, ref: string, file: { mime: string; sizeBytes: number }) {
    await this.tx.withTx((tx) => this.worker(tx, user, ref));
    return this.storage.presignUpload(file);
  }

  /** OCR + TIN + EBM checks of an uploaded photo; saves nothing. Outside calls run before any transaction. */
  async scan(user: SessionUser, ref: string, uploadKey: string) {
    const { r, all } = await this.tx.withTx(async (tx) => {
      const r = await this.worker(tx, user, ref);
      return { r, all: await this.repo.receipts(tx, r.id) };
    });
    const upload = await this.storage.verifyUpload(uploadKey);
    const read = await this.ocr.readReceipt(await this.storage.read(upload.storageKey), upload.mime);
    const view = receiptsView(r.items, all, this.returned(r));
    const line = suggestLine(view.lines, read.amount);
    const fields = { vendor: read.vendor, amount: read.amount, date: read.date, tin: read.tin, vat: read.vat, ebm: cleanEbm(read.ebmNumber), readConfidence: read.confidence };
    const warnings = await this.verify(fields.tin, fields.ebm);
    const issues =
      read.amount !== undefined && read.date
        ? await this.tx.withTx(async (tx) => this.issues(r, line.index, { total: read.amount!, date: read.date!, tin: read.tin, ebm: fields.ebm, vat: read.vat }, await this.usedEbm(tx, fields.ebm)))
        : [];
    return { fields, line, issues, warnings };
  }

  async save(user: SessionUser, ref: string, f: ReceiptInputBody) {
    const other = f.proofKind === 'other';
    const ebm = other ? undefined : cleanEbm(f.ebm);
    const tin = f.tin?.replace(/\s/g, '') || undefined;
    const vat = other ? undefined : f.vat;
    await this.tx.withTx((tx) => this.worker(tx, user, ref)); // fail fast, before talking to providers
    const upload = f.uploadKey ? await this.storage.verifyUpload(f.uploadKey) : undefined;
    const warnings = await this.verify(tin, ebm);
    try {
      return await this.tx.withTx(async (tx) => {
        const r = await this.worker(tx, user, ref, true);
        if (!r.items[f.line]) throw new AppError('invalid', 'Choose the line this receipt covers.');
        const used = await this.usedEbm(tx, ebm);
        const issues = this.issues(r, f.line, { total: f.amount, date: f.date, tin, ebm, vat }, used);
        const block = issues.find((i) => i.blocking);
        if (used.length) throw new AppError('conflict', `This EBM number is already on ${used[0].ref}.`);
        if (block) throw new AppError('invalid', block.message, issues.map((i) => ({ field: i.field, message: i.message })));
        const documentId = upload && (await this.document(tx, upload, r, f.fileName));
        const [row] = await tx
          .insert(receipts)
          .values({
            companyId: r.companyId,
            createdBy: user.userId,
            requisitionId: r.id,
            amount: f.amount,
            date: f.date,
            vendor: f.vendor,
            line: f.line,
            documentId,
            ebmNumber: ebm,
            tin,
            vat,
            source: f.source,
            readConfidence: f.readConfidence,
            proofKind: other || !ebm ? 'other' : 'ebm',
            text: [f.vendor, ...(tin ? [`TIN ${tin}`] : []), f.date, ...(f.fileName ? [f.fileName] : []), `TOTAL  ${rwf(f.amount)}`, ebm ? `EBM N°: ${ebm}` : 'No EBM number'],
          })
          .returning();
        await this.record('create', r, `Added a receipt of ${rwf(f.amount)} for “${r.items[f.line].description}”`);
        return { receipt: toReceipt(row), warnings: [...warnings, ...issues.map((i) => i.message)] };
      });
    } catch (e) {
      if (isDuplicate(e)) throw new AppError('conflict', 'This EBM number is already on another receipt.');
      throw e;
    }
  }

  remove(user: SessionUser, ref: string, id: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.worker(tx, user, ref, true);
      const [row] = await tx.delete(receipts).where(and(eq(receipts.id, id), eq(receipts.requisitionId, r.id))).returning();
      if (!row) throw new AppError('not-found', 'Receipt not found.');
      await this.record('delete', r, `Removed a receipt of ${rwf(row.amount)}`);
    });
  }

  /** The requester says they sent unused cash back; Finance confirms it in reconcile. */
  declareCashReturn(user: SessionUser, ref: string, p: { amount: bigint; reference: string }) {
    return this.tx.withTx(async (tx) => {
      const r = await this.worker(tx, user, ref, true);
      const { remaining } = receiptsView(r.items, await this.repo.receipts(tx, r.id), 0n).coverage;
      if (p.amount > remaining) throw new AppError('invalid', `Only ${rwf(remaining)} is left to cover.`);
      const declared = { amount: p.amount.toString(), reference: p.reference, at: this.clock.now().toISOString() };
      await this.repo.update(tx, r.id, { cashReturnDeclared: declared }, r.version);
      await this.record('update', r, `Returned ${rwf(p.amount)} unused (${p.reference})`);
      return declared;
    });
  }

  send(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.worker(tx, user, ref, true);
      const view = receiptsView(r.items, await this.repo.receipts(tx, r.id), this.returned(r));
      if (!view.coverage.canSend) throw new AppError('conflict', `${view.hint} first.`);
      await this.repo.update(tx, r.id, { status: 'receipts-submitted', infoRequest: null }, r.version);
      const count = view.lines.reduce((s, l) => s + l.receipts.length, 0);
      await this.toFinance(tx, r, `${count} receipt(s) for ${r.title}${view.returned ? `, ${rwf(view.returned)} returned` : ''}.`);
      await this.record('update', r, 'Sent receipts to Finance');
      return { status: 'receipts-submitted' };
    });
  }

  /** Bulk add by the requester or Finance; goes straight to Finance. */
  addBatch(user: SessionUser, ref: string, body: ReceiptBatch) {
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref }, true);
      if (r.requesterId !== user.userId && !isFinance(user)) throw new AppError('forbidden', 'Only the requester or Finance can add receipts.');
      if (r.status !== 'paid' && r.status !== 'receipts-submitted') throw new AppError('conflict', 'Receipts are added after payment.');
      const rows = body.receipts.map((x) => {
        const ebm = cleanEbm(x.ebmNumber);
        if (!r.items[x.line]) throw new AppError('invalid', 'Choose the line this receipt covers.');
        if (ebm && !EBM_RE.test(ebm)) throw new AppError('invalid', 'EBM number looks like SDC-0000-000000');
        return {
          companyId: r.companyId,
          createdBy: user.userId,
          requisitionId: r.id,
          amount: x.amount,
          date: x.date,
          vendor: x.vendor,
          line: x.line,
          ebmNumber: ebm,
          proofKind: ebm ? ('ebm' as const) : ('other' as const),
          text: [x.vendor, x.date, ...(x.fileName ? [x.fileName] : []), `TOTAL  ${rwf(x.amount)}`, ebm ? `EBM N°: ${ebm}` : 'No EBM number'],
        };
      });
      const added = await tx.insert(receipts).values(rows).onConflictDoNothing().returning();
      if (added.length !== rows.length) throw new AppError('conflict', 'An EBM number is already on another receipt.');
      await this.repo.update(tx, r.id, { status: 'receipts-submitted', infoRequest: null }, r.version);
      await this.toFinance(tx, r, `${added.length} receipt(s) for ${r.title}.`);
      await this.record('create', r, `Uploaded ${added.length} receipt(s)`);
      return { items: added.map(toReceipt) };
    });
  }

  remind(user: SessionUser, ref: string, message?: string) {
    if (!isFinance(user)) throw new AppError('forbidden', 'Only Finance sends receipt reminders.');
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref });
      if (r.status !== 'paid') throw new AppError('conflict', 'This request is not waiting for receipts.');
      await this.tell(tx, r, `Receipts for ${r.ref}`, message || `Please upload the receipts for ${r.title}.`, `${href(r)}/receipts`);
      await this.record('update', r, 'Sent a receipt reminder');
      return { requesterId: r.requesterId };
    });
  }

  // ── Finance reconciliation ──────────────────────────────────────────────
  setActual(user: SessionUser, ref: string, line: number, amount: bigint | null, ifMatch?: number) {
    return this.reconciling(user, ref, async (tx, r, rec) => {
      checkVersion(r.version, ifMatch);
      if (!r.items[line]) throw new AppError('invalid', 'Unknown line.');
      const actuals = r.items.map((_, i) => (i === line ? (amount?.toString() ?? null) : (rec.actuals[i] ?? null)));
      await this.patch(tx, r, { ...rec, actuals });
      await this.record('update', r, `Set the actual spend of line ${line + 1} to ${amount === null ? 'the receipt total' : rwf(amount)}`);
      return {};
    });
  }

  accept(user: SessionUser, ref: string, receiptId: string, reason: string) {
    return this.reconciling(user, ref, async (tx, r, rec) => {
      if (!(await this.repo.receipts(tx, r.id)).some((x) => x.id === receiptId)) throw new AppError('not-found', 'Receipt not found.');
      await this.patch(tx, r, { ...rec, accepted: [...rec.accepted.filter((a) => a.receiptId !== receiptId), { receiptId, reason, byId: user.userId }] });
      await this.record('update', r, `Accepted a receipt without EBM: ${reason}`);
      return {};
    });
  }

  /** The chosen receipts are rejected and the request goes back to "receipts due". */
  requestNew(user: SessionUser, ref: string, ids: string[], message: string) {
    return this.reconciling(user, ref, async (tx, r) => {
      const mine = await this.repo.receipts(tx, r.id);
      if (ids.some((id) => !mine.some((x) => x.id === id))) throw new AppError('not-found', 'Receipt not found.');
      for (const id of ids) await tx.update(receipts).set({ status: 'rejected' }).where(eq(receipts.id, id));
      await this.repo.update(tx, r.id, { status: 'paid', infoRequest: this.info(user, message) }, r.version);
      await this.tell(tx, r, `New receipt needed · ${r.ref}`, message, `${href(r)}/reconcile`);
      await this.record('update', r, `Asked for a new receipt: ${message}`);
      return { requesterId: r.requesterId };
    });
  }

  reject(user: SessionUser, ref: string, reason: string) {
    return this.reconciling(user, ref, async (tx, r, rec) => {
      await tx.update(receipts).set({ status: 'rejected' }).where(and(eq(receipts.requisitionId, r.id), eq(receipts.status, 'submitted')));
      // Money already returned or topped up stays on record: it was posted to the ledger.
      const kept = rec.returned || rec.topUp ? { actuals: [], accepted: [], returned: rec.returned, topUp: rec.topUp } : null;
      await this.repo.update(tx, r.id, { status: 'paid', reconcile: kept, infoRequest: this.info(user, reason) }, r.version);
      await this.tell(tx, r, `Receipts rejected · ${r.ref}`, reason, `${href(r)}/reconcile`);
      await this.record('reject', r, `Rejected receipts: ${reason}`, { status: ['receipts-submitted', 'paid'] });
      return { requesterId: r.requesterId };
    });
  }

  /** Unspent cash handed back: money into the account and the same expense line goes down. */
  cashReturn(user: SessionUser, ref: string, p: CashReturn) {
    this.notFuture(p.date);
    return this.reconciling(user, ref, async (tx, r, rec) => {
      const { unspent } = reconcileView(r.items, await this.repo.receipts(tx, r.id), rec, paidDate(r));
      if (p.amount !== unspent) throw new AppError('invalid', `The unspent amount is ${rwf(unspent)}.`);
      // A corrected amount replaces the earlier return: post it back out first.
      if (rec.returned) await this.move(tx, r, { ...rec.returned, amount: BigInt(rec.returned.amount) }, 'out', `${r.ref} – cash return corrected`);
      await this.move(tx, r, p, 'in', `${r.ref} – unspent cash returned`);
      await this.patch(tx, r, { ...rec, returned: { ...p, amount: p.amount.toString() } });
      await this.record('create', r, `Recorded ${rwf(p.amount)} returned`);
      return { returned: p.amount };
    });
  }

  /** Actual spend above what was paid: Finance pays the difference (receipts cap it at 5% per line). */
  topUp(user: SessionUser, ref: string, p: TopUp) {
    this.notFuture(p.date);
    return this.reconciling(user, ref, async (tx, r, rec) => {
      if (r.requesterId === user.userId) throw new AppError('forbidden', "You can't pay your own request.");
      if (rec.topUp) throw new AppError('conflict', 'The difference was already paid.');
      const { unspent, paid } = reconcileView(r.items, await this.repo.receipts(tx, r.id), rec, paidDate(r));
      const over = -unspent;
      if (over <= 0n) throw new AppError('invalid', 'Nothing was spent above the payment.');
      if (over * 20n > paid) throw new AppError('invalid', 'More than 5% above the payment. Raise a new request for it.');
      await this.move(tx, r, { ...p, amount: over }, 'out', `${r.ref} – top-up`);
      await this.patch(tx, r, { ...rec, topUp: { amount: over.toString(), accountId: p.accountId, reference: p.reference, date: p.date } });
      await this.record('pay', r, `Paid a top-up of ${rwf(over)}`);
      return { amount: over };
    });
  }

  /** Every line has a receipt or reason and the difference is settled: book the actual and close. */
  complete(user: SessionUser, ref: string) {
    return this.reconciling(user, ref, async (tx, r, rec) => {
      if (r.requesterId === user.userId) throw new AppError('forbidden', "You can't close your own request.");
      const view = reconcileView(r.items, await this.repo.receipts(tx, r.id), rec, paidDate(r));
      if (view.blockers.length) throw new AppError('invalid', view.blockers[0]);
      const reconcile = { ...rec, actuals: view.lines.map((l) => l.actual.toString()), completedAt: this.clock.now().toISOString(), completedBy: user.userId };
      await this.repo.update(tx, r.id, { status: 'reconciled', reconcile }, r.version);
      await tx.update(receipts).set({ status: 'accepted' }).where(and(eq(receipts.requisitionId, r.id), eq(receipts.status, 'submitted')));
      await this.notify.notify(tx, { userIds: [r.requesterId], type: 'payment', module: 'operations', title: `${r.ref} closed`, body: `${rwf(view.actual)} booked. Thanks for the receipts.`, href: href(r) });
      await this.record('update', r, `Booked ${rwf(view.actual)} and closed the advance`, { status: ['receipts-submitted', 'reconciled'] });
      return { actual: view.actual };
    });
  }

  // ── Helpers ─────────────────────────────────────────────────────────────
  private reconciling<T>(user: SessionUser, ref: string, fn: (tx: Tx, r: Requisition, rec: Reconcile) => Promise<T>) {
    assertCan(user, 'transactions', 'edit');
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref }, true);
      if (r.status !== 'receipts-submitted') throw new AppError('conflict', r.status === 'reconciled' ? `${r.ref} is already complete.` : 'There are no receipts to check yet.');
      return fn(tx, r, r.reconcile ?? { actuals: r.items.map(() => null), accepted: [] });
    });
  }

  /** Requester (or Finance) working receipts on a paid request. */
  private async worker(tx: Tx, user: SessionUser, ref: string, lock = false) {
    const r = await this.repo.get(tx, { ref }, lock);
    if (r.requesterId !== user.userId && !isFinance(user)) throw new AppError('forbidden', 'Only the requester or Finance can add receipts.');
    if (r.status !== 'paid') throw new AppError('conflict', r.status === 'receipts-submitted' ? 'These receipts are already with Finance.' : 'Receipts are added after payment.');
    return r;
  }

  private returned(r: Requisition) {
    return BigInt(r.reconcile?.returned?.amount ?? r.cashReturnDeclared?.amount ?? 0);
  }

  private issues(r: Requisition, line: number, input: Parameters<typeof validateReceipt>[0], used: { ref: string }[]) {
    const it = r.items[line] ?? r.items[0];
    const today = this.clock.today();
    return validateReceipt(input, {
      lineAmount: it ? BigInt(it.qty) * it.unitPrice : requisitionTotal(r.items),
      paidAt: paidDate(r) ?? today,
      today,
      usedEbm: used.length && input.ebm ? [input.ebm] : [],
    });
  }

  /** Live receipts carrying this EBM number, company-wide. */
  private usedEbm(tx: Tx, ebm: string | undefined) {
    if (!ebm) return Promise.resolve([]);
    return tx
      .select({ ref: requisitions.ref })
      .from(receipts)
      .innerJoin(requisitions, eq(requisitions.id, receipts.requisitionId))
      .where(and(eq(receipts.ebmNumber, ebm), ne(receipts.status, 'rejected')));
  }

  /** RRA checks as warnings only: a provider outage must not block a receipt. */
  private async verify(tin?: string, ebm?: string) {
    const warnings: string[] = [];
    try {
      if (tin && TIN_RE.test(tin) && !(await this.tins.lookup(tin))) warnings.push('This TIN is not registered with RRA.');
      if (ebm && EBM_RE.test(ebm) && !(await this.ebm.verifyReceipt(ebm)).valid) warnings.push('RRA does not recognise this EBM number.');
    } catch {
      warnings.push('RRA checks are unavailable right now.');
    }
    return warnings;
  }

  private async document(tx: Tx, upload: VerifiedUpload, r: Requisition, name?: string) {
    const doc = await this.storage.createDocument(tx, upload, { name: name || `Receipt ${r.ref}`, folder: 'receipts', link: { entityType: 'requisition', entityId: r.id } });
    return doc.id;
  }

  private move(tx: Tx, r: Requisition, p: { accountId: string; amount: bigint; reference: string; date: string; method?: TopUp['method'] }, direction: 'in' | 'out', memo: string) {
    return this.ledger.moveMoney(tx, {
      accountId: p.accountId,
      amount: p.amount,
      direction,
      ledgerCode: r.category,
      date: p.date,
      memo,
      source: { type: 'requisition', id: r.id, ref: r.ref },
      departmentId: r.departmentId,
      counterparty: direction === 'in' ? 'Requester' : r.payee.name,
      reference: p.reference,
      method: p.method,
    });
  }

  private patch(tx: Tx, r: Requisition, reconcile: Reconcile) {
    return this.repo.update(tx, r.id, { reconcile }, r.version);
  }

  private info(user: SessionUser, message: string) {
    return { message, byId: user.userId, at: this.clock.now().toISOString() };
  }

  private notFuture(date: string) {
    if (date > this.clock.today()) throw new AppError('invalid', "The date can't be in the future.");
  }

  private tell(tx: Tx, r: Requisition, title: string, body: string, to: string) {
    return this.notify.notify(tx, { userIds: [r.requesterId], type: 'reminder', module: 'operations', title, body, href: to });
  }

  private async toFinance(tx: Tx, r: Requisition, body: string) {
    const finance = await tx.select({ id: users.id }).from(users).where(and(eq(users.role, 'finance-manager'), eq(users.status, 'active')));
    await this.notify.notify(tx, { userIds: finance.map((u) => u.id), type: 'reminder', module: 'operations', title: `Receipts to check · ${r.ref}`, body, href: `${href(r)}/reconcile` });
  }

  private record(action: 'create' | 'update' | 'delete' | 'reject' | 'pay', r: Requisition, summary: string, diff?: Record<string, [unknown, unknown]>) {
    return this.audit.record({ action, entity: 'requisition', entityId: r.id, entityRef: r.ref, summary, diff });
  }
}
