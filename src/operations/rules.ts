/** Requisition and receipt rules (port of pec_web selectors/requisitions.ts, receipts.ts, lib/receipt.ts). Pure; money is bigint. */
import { addDays, daysBetween } from '../domain/dates.js';

export const BATCH_APPROVE_MAX = 200_000n;
export const EBM_RE = /^SDC-\d{4}-\d{6}$/;
export const TIN_RE = /^\d{9}$/;
/** Expense ledger codes a requisition can be filed under. Anything else could post to a bank or control account. */
export const CATEGORIES = ['5300', '5600', '5200', '5950', '5700', '5800', '5510'];
/** Receipts are due this many days after payment. */
export const RECEIPTS_DUE_DAYS = 7;

export type Item = { description: string; qty: number; unitPrice: bigint };
export type ReceiptLike = { id: string; amount: bigint; date: string; line: number | null; status: string; ebmNumber: string | null };
export type Reconcile = {
  /** Actual spend per item line as digit strings; null = the receipt total. */
  actuals: (string | null)[];
  accepted: { receiptId: string; reason: string; byId: string }[];
  returned?: { amount: string; accountId: string; reference: string; date: string };
  topUp?: { amount: string; accountId: string; reference: string; date: string };
  completedAt?: string;
  completedBy?: string;
};

export const lineTotal = (i: Item) => BigInt(i.qty) * i.unitPrice;
export const requisitionTotal = (items: readonly Item[]) => items.reduce((s, i) => s + lineTotal(i), 0n);
const sum = (xs: readonly { amount: bigint }[]) => xs.reduce((s, x) => s + x.amount, 0n);
export const rwf = (n: bigint) => `${n.toLocaleString('en-US')} RWF`;

export type Draft = { title: string; category: string; neededBy: string; purpose: string; items: Item[]; payee: { name: string }; attachments: readonly unknown[] };
const filled = (i: Item) => i.description.trim() !== '' || i.unitPrice !== 0n;
export const filledItems = (items: Item[]) => items.filter(filled);

/** Field -> message; empty = can be submitted. */
export function requisitionErrors(r: Draft, quotesNeeded: number, quotesAbove: number | null, asOf: string): Record<string, string> {
  const e: Record<string, string> = {};
  if (!r.title.trim()) e.title = 'Add a title.';
  else if (r.title.length > 80) e.title = 'Keep the title under 80 characters.';
  if (!CATEGORIES.includes(r.category)) e.category = 'Choose a category.';
  if (!r.neededBy) e.neededBy = 'Pick the date you need the money by.';
  else if (r.neededBy < asOf) e.neededBy = "Needed-by date can't be in the past.";
  if (r.purpose.trim().length < 20) e.purpose = 'Describe the purpose (at least 20 characters).';
  else if (r.purpose.length > 200) e.purpose = 'Keep the purpose under 200 characters.';
  if (!r.items.some(filled)) e.items = 'Add at least one item.';
  r.items.forEach((it, i) => {
    if (!filled(it)) return;
    if (!it.description.trim()) e[`items.${i}.description`] = 'Describe the item.';
    if (!Number.isInteger(it.qty) || it.qty < 1) e[`items.${i}.qty`] = 'Quantity must be 1 or more.';
    if (it.unitPrice <= 0n) e[`items.${i}.unitPrice`] = 'Unit price must be a whole amount in RWF.';
  });
  if (!r.payee.name.trim()) e.payee = 'Choose who gets paid.';
  if (quotesNeeded && r.attachments.length < quotesNeeded) {
    e.quotes = `Requests over ${(quotesAbove ?? 0).toLocaleString('en-US')} RWF need ${quotesNeeded} quotes — ${r.attachments.length} attached.`;
  }
  return e;
}

// ── Receipts ──────────────────────────────────────────────────────────────
/** VAT inside an 18%-inclusive total, half up. */
export const vatInside = (total: bigint) => (total * 36n + 118n) / 236n;

export type ReceiptInput = { total: bigint; date: string; tin?: string; ebm?: string; vat?: bigint };
export type ReceiptIssue = { field: 'total' | 'date' | 'tin' | 'ebm' | 'vat'; message: string; blocking: boolean };

export function validateReceipt(r: ReceiptInput, ctx: { lineAmount: bigint; paidAt: string; today: string; usedEbm: readonly string[] }): ReceiptIssue[] {
  const out: ReceiptIssue[] = [];
  const add = (field: ReceiptIssue['field'], message: string, blocking = true) => out.push({ field, message, blocking });
  if (r.total <= 0n) add('total', 'Enter the receipt total');
  else if (r.total > (ctx.lineAmount * 105n + 50n) / 100n) add('total', 'More than 5% above the line amount');
  if (r.date > ctx.today) add('date', 'Date is in the future');
  else if (r.date < addDays(ctx.paidAt, -30)) add('date', 'Older than the payment window (30 days before payout)');
  if (r.tin && !TIN_RE.test(r.tin)) add('tin', 'TIN must be 9 digits');
  if (r.ebm) {
    if (!EBM_RE.test(r.ebm)) add('ebm', 'EBM number looks like SDC-0000-000000');
    else if (ctx.usedEbm.includes(r.ebm)) add('ebm', 'This EBM receipt is already on another receipt');
  }
  const expected = vatInside(r.total);
  if (r.vat !== undefined && r.ebm && r.total > 0n && (r.vat - expected > 1n || expected - r.vat > 1n)) add('vat', `VAT should be ${expected} (18/118 of the total)`, false);
  return out;
}

/** Exact amount match, else the nearest line without a receipt. */
export function suggestLine(lines: readonly { index: number; amount: bigint; receipts: unknown[] }[], amount: bigint | undefined) {
  const open = lines.filter((l) => !l.receipts.length);
  if (amount === undefined) return { index: open[0]?.index ?? 0, exact: false };
  const exact = open.find((l) => l.amount === amount);
  if (exact) return { index: exact.index, exact: true };
  const gap = (x: bigint) => (x > amount ? x - amount : amount - x);
  const near = [...open].sort((a, b) => Number(gap(a.amount) - gap(b.amount)))[0];
  return { index: near?.index ?? 0, exact: false };
}

/** Requester's view: lines, what is covered, what is left. */
export function receiptsView<R extends ReceiptLike>(items: readonly Item[], receipts: readonly R[], returnedAmount: bigint) {
  const mine = receipts.filter((x) => x.status !== 'rejected');
  const lines = items.map((it, index) => ({ index, name: it.description, amount: lineTotal(it), receipts: mine.filter((x) => (x.line ?? 0) === index) }));
  const paid = sum(lines);
  const covered = sum(mine);
  const left = paid - covered - returnedAmount;
  const needs = lines.filter((l) => !l.receipts.length).length;
  const remaining = left > 0n ? left : 0n;
  const canSend = left <= 0n;
  return {
    lines,
    paid,
    covered,
    returned: returnedAmount,
    coverage: { remaining, over: left < 0n ? -left : 0n, ratio: paid > 0n ? Math.min(1, Number(covered + returnedAmount) / Number(paid)) : 1, canSend },
    hint: canSend ? undefined : `Add ${needs > 1 ? `${needs} receipts` : 'a receipt'} or return ${rwf(remaining)}`,
  };
}

/** Finance's view (S35): lines vs receipts; default actual = the receipt total. */
export function reconcileView<R extends ReceiptLike>(items: readonly Item[], all: readonly R[], rec: Reconcile | null, paidAt: string | undefined) {
  const receipts = all.filter((x) => x.status !== 'rejected').sort((a, b) => a.id.localeCompare(b.id));
  const tagOf = (rc: R) => `R${receipts.indexOf(rc) + 1}`;
  const acceptedOf = (id: string) => rec?.accepted.find((a) => a.receiptId === id);
  const lines = items.map((it, index) => {
    const paid = lineTotal(it);
    const onLine = receipts.filter((x) => x.line === index);
    const mine = onLine.length ? onLine : items.length === 1 ? receipts : [];
    const receipt = mine[0];
    const override = rec?.actuals[index];
    const actual = override != null ? BigInt(override) : receipt ? sum(mine) : paid;
    const unexplained = mine.filter((x) => !x.ebmNumber && !acceptedOf(x.id));
    const accepted = mine.map((x) => acceptedOf(x.id)).find(Boolean);
    let check: { state: 'ok' | 'warn' | 'fail'; text: string };
    if (!receipt) check = { state: 'fail', text: 'No receipt' };
    else if (unexplained.length) check = { state: 'warn', text: 'Handwritten receipt' };
    else if (sum(mine) !== actual) check = { state: 'warn', text: `Receipt says ${sum(mine).toLocaleString('en-US')}` };
    else if (accepted) check = { state: 'ok', text: 'Accepted without EBM' };
    else check = { state: 'ok', text: actual < paid ? 'Matches · under budget' : 'Matches' };
    return { index, description: it.description, paid, actual, receipt, tag: receipt && tagOf(receipt), check, accepted };
  });
  const paid = lines.reduce((s, l) => s + l.paid, 0n);
  const actual = lines.reduce((s, l) => s + l.actual, 0n);
  const unspent = paid - actual;
  const receiptTotal = sum(receipts);
  const noEbm = receipts.filter((x) => !x.ebmNumber && !acceptedOf(x.id));
  const early = receipts.filter((x) => paidAt && x.date < paidAt);
  const missing = lines.filter((l) => !l.receipt).length;
  const check = (ok: boolean, good: string, bad: string, badState: 'warn' | 'fail' = 'warn') => ({ state: ok ? ('ok' as const) : badState, text: ok ? good : bad });
  const checks = [
    check(receiptTotal === actual, 'Amounts match the receipts', `Receipts total ${receiptTotal.toLocaleString('en-US')} vs actual ${actual.toLocaleString('en-US')}`),
    check(!early.length, 'Dated after payment', `Receipt ${early.map(tagOf).join(', ')} is dated before the payment (${paidAt})`),
    check(!noEbm.length, 'EBM receipts', `No EBM number (${noEbm.map(tagOf).join(', ')})`),
    check(!missing, 'Every line has a receipt', `${missing} line(s) without a receipt`, 'fail'),
  ];
  const blockers: string[] = [];
  if (!receipts.length) blockers.push('No receipts uploaded yet.');
  else if (missing || lines.some((l) => l.check.text === 'Handwritten receipt')) blockers.push('Every line needs a receipt or an accepted reason.');
  if (unspent > 0n && (!rec?.returned || BigInt(rec.returned.amount) !== unspent)) {
    blockers.push(`Unspent ${rwf(unspent)} must be returned or recorded before completing.`);
  }
  if (unspent < 0n && (!rec?.topUp || BigInt(rec.topUp.amount) !== -unspent)) {
    blockers.push(`Actual is ${rwf(-unspent)} above what was paid. Lower it or record the top-up.`);
  }
  return { receipts, lines, paid, actual, unspent, returned: rec?.returned, topUp: rec?.topUp, checks, passed: checks.filter((c) => c.state === 'ok').length, blockers };
}

// ── Lifecycle ─────────────────────────────────────────────────────────────
export function reqStage(status: string) {
  const stages: Record<string, string> = {
    draft: 'draft', 'pending-approval': 'in-approval', 'changes-requested': 'in-approval', approved: 'to-pay',
    paid: 'receipts-due', 'receipts-submitted': 'to-check', reconciled: 'completed',
  };
  return stages[status] ?? 'rejected';
}
const SHORT_ROLE: Record<string, string> = { 'department-manager': 'Manager', 'finance-manager': 'Finance', ceo: 'CEO' };
export const shortRole = (role: string) => SHORT_ROLE[role] ?? role;

export type Dot = { label: string; state: 'done' | 'current' | 'upcoming' | 'blocked' | 'skipped'; at?: string; who?: string };
export type TrackStep = { approverRole: string; decision: string; decidedAt: Date | null; approverName?: string | null };

/** Submitted → each approver → Paid → Receipts → Complete. */
export function requisitionTrack(
  r: { status: string; submittedAt: Date | null; paidAt?: string; completedAt?: string },
  steps: readonly TrackStep[],
  requester?: string,
): Dot[] {
  const out: Dot[] = [{ label: 'Submitted', state: r.status === 'draft' ? 'current' : 'done', at: r.submittedAt?.toISOString(), who: requester }];
  let blocked = false;
  for (const a of steps) {
    const state: Dot['state'] =
      a.decision === 'approved' ? 'done'
      : a.decision === 'rejected' || a.decision === 'changes-requested' ? 'blocked'
      : a.decision === 'skipped' ? 'skipped'
      : blocked ? 'upcoming' : 'current';
    if (state === 'current' || state === 'blocked') blocked = true;
    out.push({ label: shortRole(a.approverRole), state, at: a.decidedAt?.toISOString(), who: a.approverName ?? undefined });
  }
  const done = r.status === 'receipts-submitted' || r.status === 'reconciled';
  out.push({ label: 'Paid', state: r.paidAt ? 'done' : r.status === 'approved' ? 'current' : 'upcoming', at: r.paidAt });
  out.push({ label: 'Receipts', state: done ? 'done' : r.status === 'paid' ? 'current' : 'upcoming' });
  out.push({ label: 'Complete', state: r.status === 'reconciled' ? 'done' : r.status === 'receipts-submitted' ? 'current' : 'upcoming', at: r.completedAt });
  const closed = r.status === 'rejected' || r.status === 'cancelled';
  return closed ? out.map((d) => (d.state === 'current' ? { ...d, state: 'upcoming' } : d)) : out;
}

/** Age or deadline chip. `submitted` and `paid` are Kigali dates. */
export function requisitionAge(status: string, submitted: string | undefined, paid: string | undefined, asOf: string) {
  if (status === 'paid' && paid) {
    const d = daysBetween(asOf, addDays(paid, RECEIPTS_DUE_DAYS));
    if (d < 0) return { label: `Receipts overdue ${-d}d`, tone: 'danger' };
    return { label: d === 0 ? 'Receipts due today' : `Receipts due in ${d}d`, tone: d <= 2 ? 'warning' : 'neutral' };
  }
  if ((status === 'pending-approval' || status === 'changes-requested') && submitted) {
    const d = daysBetween(submitted, asOf);
    return { label: d <= 0 ? 'Today' : `${d} day${d === 1 ? '' : 's'}`, tone: d >= 4 ? 'danger' : d >= 2 ? 'warning' : 'info' };
  }
  return undefined;
}
