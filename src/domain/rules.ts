// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/** Business rules in one place. Money is whole RWF; every rule here is unit-tested. */
import { addDays, addMonths, daysBetween, periodOf } from "./dates.js";
import type { DepartmentId } from "./common.js";
import type { RoleSlug } from "./people.js";
import type { ApprovalRule, ApprovalSubject, RuleCondition } from "./operations.js";
import type { RentFrequency } from "./real-estate.js";

/** Half-up rounding to whole RWF, symmetric for negatives (−2.5 → −3). */
export function roundHalfUp(x: number): number {
  return Math.sign(x) * Math.round(Math.abs(x) + 1e-9);
}

// ── VAT ────────────────────────────────────────────────────────────────────
export const VAT_RATE = 0.18;
export type VatCode = "standard" | "zero" | "exempt";

/** VAT on a VAT-exclusive (net) amount. */
export function vatOnNet(net: number, code: VatCode = "standard"): number {
  return code === "standard" ? roundHalfUp(net * VAT_RATE) : 0;
}
/** Net → gross (VAT-exclusive → VAT-inclusive). Used for invoices. */
export function grossFromNet(net: number, code: VatCode = "standard") {
  const vat = vatOnNet(net, code);
  return { net, vat, gross: net + vat };
}
/** Gross → net (VAT-inclusive → VAT-exclusive). Used for shop and ticket prices. */
export function netFromGross(gross: number, code: VatCode = "standard") {
  if (code !== "standard") return { net: gross, vat: 0, gross };
  const net = roundHalfUp(gross / (1 + VAT_RATE));
  return { net, vat: gross - net, gross };
}
export type TaxLine = { quantity: number; unitPrice: number; vat: VatCode; discount?: number };
/** Invoice totals, VAT rounded per line (as on an RRA EBM invoice). Prices are VAT-exclusive. */
export function invoiceTotals(lines: TaxLine[]) {
  let subtotal = 0;
  let vat = 0;
  for (const l of lines) {
    const net = roundHalfUp(l.quantity * l.unitPrice) - (l.discount ?? 0);
    subtotal += net;
    vat += vatOnNet(net, l.vat);
  }
  return { subtotal, vat, total: subtotal + vat };
}
/** VAT contained in VAT-inclusive lines (shop orders, tickets), per line. */
export function inclusiveTotals(lines: TaxLine[]) {
  let gross = 0;
  let vat = 0;
  for (const l of lines) {
    const g = roundHalfUp(l.quantity * l.unitPrice) - (l.discount ?? 0);
    gross += g;
    vat += netFromGross(g, l.vat).vat;
  }
  return { net: gross - vat, vat, gross };
}

/** VAT-inclusive shop order total: lines − line discounts − order discount + delivery. */
export function orderTotal(o: { lines: { unitPrice: number; qty: number; discount: number }[]; discount: number; deliveryFee: number }): number {
  return o.lines.reduce((s, l) => s + l.unitPrice * l.qty - l.discount, 0) - o.discount + o.deliveryFee;
}
/** Output VAT inside a shop order, per line (delivery is a standard-rated line). */
export function orderVat(o: Parameters<typeof orderTotal>[0]): number {
  return inclusiveTotals([
    ...o.lines.map((l) => ({ quantity: l.qty, unitPrice: l.unitPrice, discount: l.discount, vat: "standard" as const })),
    { quantity: 1, unitPrice: o.deliveryFee - o.discount, vat: "standard" as const },
  ]).vat;
}

/**
 * Splits a VAT-inclusive total into a standard-rated net and a zero-rated rounding remainder
 * (0 or 1 RWF) so an invoice built from it totals exactly `gross`.
 */
export function netForGross(gross: number): { net: number; rounding: number } {
  let net = Math.floor(gross / (1 + VAT_RATE)) + 1;
  while (net > 0 && net + vatOnNet(net) > gross) net--;
  return { net, rounding: gross - net - vatOnNet(net) };
}

// ── Withholding ────────────────────────────────────────────────────────────
export const WITHHOLDING_RATE = 0.15;
export function withholding(amount: number): number {
  return roundHalfUp(amount * WITHHOLDING_RATE);
}

// ── Approvals ──────────────────────────────────────────────────────────────
/** Highest amount each role can approve alone; null = unlimited, absent = cannot approve. */
export const APPROVAL_LIMITS: Partial<Record<RoleSlug, number | null>> = {
  "department-manager": 2_000_000,
  "finance-manager": 5_000_000,
  ceo: null,
};
export const STOCK_WRITE_OFF_THRESHOLD = 100_000;
export const REFUND_THRESHOLD = 200_000;
/** Contracts worth more than this go through the "contract" approval flow before signing. */
export const CONTRACT_APPROVAL_THRESHOLD = 5_000_000;

export function approvalLimit(role: RoleSlug): number | null | undefined {
  return APPROVAL_LIMITS[role];
}
export function withinLimit(role: RoleSlug, amount: number, override?: number): boolean {
  if (override !== undefined) return amount <= override;
  const limit = approvalLimit(role);
  return limit === null ? true : limit !== undefined && amount <= limit;
}

/** Amount above which a subject needs any approval at all (0 = always). */
export function approvalThreshold(subject: ApprovalSubject): number {
  if (subject === "stock-write-off") return STOCK_WRITE_OFF_THRESHOLD;
  if (subject === "refund") return REFUND_THRESHOLD;
  if (subject === "contract") return CONTRACT_APPROVAL_THRESHOLD;
  return 0;
}

export type ApprovalRouteInput = {
  subject: ApprovalSubject;
  amount: number;
  department: DepartmentId;
  requesterRole?: RoleSlug;
  /** Requisition category (ledger code); used by category conditions. */
  category?: string;
};

/** The approval ladder, lowest limit first. */
export const APPROVER_LADDER: RoleSlug[] = ["department-manager", "finance-manager", "ceo"];
const OPERATING_DEPTS: DepartmentId[] = ["real-estate", "events", "ecommerce"];

export function conditionMatches(c: RuleCondition, input: ApprovalRouteInput): boolean {
  switch (c.field) {
    case "amount":
      return c.op === "gt" ? input.amount > c.value : input.amount <= c.value;
    case "department":
      return c.value.includes(input.department);
    case "category":
      return !!input.category && c.value.includes(input.category);
    case "requesterRole":
      return !!input.requesterRole && c.value.includes(input.requesterRole);
  }
}

/** Why a rule didn't match: the first failing condition in words. */
export function whyNoMatch(rule: ApprovalRule, input: ApprovalRouteInput): string | undefined {
  if (!rule.enabled) return "turned off";
  const c = rule.conditions.find((x) => !conditionMatches(x, input));
  if (!c) return undefined;
  if (c.field === "amount") return c.op === "lte" ? "amount above its limit" : "amount below its minimum";
  return `${c.field === "requesterRole" ? "requester" : c.field} doesn't match`;
}

/** Rules of one flow in run order: enabled or not, fallback always last. */
export function rulesFor(rules: ApprovalRule[], subject: ApprovalSubject): ApprovalRule[] {
  return rules.filter((r) => r.subject === subject).sort((a, b) => Number(a.fallback) - Number(b.fallback) || a.order - b.order);
}

/** First enabled rule whose conditions all match, plus the rules skipped before it and why. */
export function matchRule(rules: ApprovalRule[], input: ApprovalRouteInput): { rule?: ApprovalRule; skipped: { rule: ApprovalRule; reason: string }[] } {
  const skipped: { rule: ApprovalRule; reason: string }[] = [];
  for (const rule of rulesFor(rules, input.subject)) {
    const reason = whyNoMatch(rule, input);
    if (!reason) return { rule, skipped };
    skipped.push({ rule, reason });
  }
  return { skipped };
}

/**
 * Ordered roles that must approve. Rules (S37) pick the steps; without rules for the subject
 * the ladder is used: department manager (≤ 2M) → finance manager (≤ 5M) → CEO. Either way:
 * a department-manager step is dropped for department-less subjects (finance, admin); a requester
 * never approves their own step; and the route keeps climbing the ladder until the last role's
 * limit covers the amount, so a rule can add approvers but never strand a request. Empty = no
 * approval needed (refunds ≤ 200,000, write-offs ≤ 100,000).
 */
export function resolveApprovalRoute(input: ApprovalRouteInput, rules?: ApprovalRule[]): RoleSlug[] {
  const { subject, amount, department, requesterRole } = input;
  const threshold = approvalThreshold(subject);
  if (threshold > 0 && amount <= threshold) return [];
  const steps = (rules && matchRule(rules, input).rule?.steps) || ["department-manager"];
  const operating = OPERATING_DEPTS.includes(department);
  const route: RoleSlug[] = [];
  for (const role of steps) if ((operating || role !== "department-manager") && role !== requesterRole && !route.includes(role)) route.push(role);
  let i = Math.max(...steps.map((r) => APPROVER_LADDER.indexOf(r)));
  while ((!route.length || !withinLimit(route[route.length - 1]!, amount)) && ++i < APPROVER_LADDER.length) {
    const role = APPROVER_LADDER[i]!;
    if (role !== requesterRole && !route.includes(role)) route.push(role);
  }
  // The CEO's own request above every other limit ends with the finance manager: nobody approves themselves.
  return route;
}

/** Quotes a request needs under the matching rule (2 above its threshold, else 0). */
export function quotesRequired(rules: ApprovalRule[], input: ApprovalRouteInput): number {
  const q = matchRule(rules, input).rule?.quotesAbove;
  return q !== null && q !== undefined && input.amount > q ? 2 : 0;
}

// ── Rent ───────────────────────────────────────────────────────────────────
export const LATE_FEE_RATE = 0.05;
export const LATE_FEE_GRACE_DAYS = 10;
/**
 * 5% of the rent still unpaid once 10 days have passed since the due date. Charged once per
 * rent invoice (i.e. once per month); 0 within the grace period or when fully paid.
 */
export function lateFee(outstanding: number, dueDate: string, asOf: string): number {
  if (outstanding <= 0 || daysBetween(dueDate, asOf) <= LATE_FEE_GRACE_DAYS) return 0;
  return roundHalfUp(outstanding * LATE_FEE_RATE);
}

const MONTHS_PER: Record<RentFrequency, number> = { monthly: 1, quarterly: 3, yearly: 12 };
export type RentScheduleRow = { period: string; dueDate: string; amount: number };
/**
 * One row per billing period from lease start to end. Due on `dueDay` of the period's first
 * month (clamped to that month). A short last period is charged pro rata by months covered.
 */
export function rentSchedule(lease: { start: string; end: string; rent: number; frequency: RentFrequency; dueDay: number }): RentScheduleRow[] {
  const step = MONTHS_PER[lease.frequency];
  const rows: RentScheduleRow[] = [];
  const firstMonth = lease.start.slice(0, 8) + "01";
  for (let m = 0; ; m += step) {
    const monthStart = addMonths(firstMonth, m);
    if (monthStart > lease.end) break;
    const day = Math.min(lease.dueDay, Number(addDays(addMonths(monthStart, 1), -1).slice(8)));
    const dueDate = monthStart.slice(0, 8) + String(day).padStart(2, "0");
    let monthsCovered = 0;
    while (monthsCovered < step && addMonths(firstMonth, m + monthsCovered) <= lease.end) monthsCovered++;
    rows.push({ period: periodOf(monthStart), dueDate, amount: roundHalfUp((lease.rent * monthsCovered) / step) });
  }
  return rows;
}

// ── Commission ─────────────────────────────────────────────────────────────
/** Basis points → amount, half-up. 1000 bps = 10%. */
export function commission(basis: number, rateBps: number): number {
  return roundHalfUp((basis * rateBps) / 10_000);
}
/** Landlord payout for a period: collected rent − management commission − deductions. */
export function payoutFor(collected: number, rateBps: number, deductions = 0) {
  const fee = commission(collected, rateBps);
  return { gross: collected, commission: fee, deductions, net: collected - fee - deductions };
}
export const SALE_COMMISSION_BPS = 300;

// ── Quick approve (S63) ────────────────────────────────────────────────────
export type QuickApproveInput = {
  /** can(user, "approvals", "approve", { amount, requesterId, department }) */
  canApprove: boolean;
  amount: number;
  /** User's limit; null = unlimited, undefined = can't approve. */
  limit: number | null | undefined;
  /** Every pre-approval check (budget, quotes, TIN) passed. */
  checksOk: boolean;
  /** The approver must choose how/when to pay (e.g. "pay now"); needs the full sheet. */
  needsPayChoice: boolean;
};
/** Swipe-to-approve only when nothing needs a human look. */
export function canQuickApprove(i: QuickApproveInput): boolean {
  const within = i.limit === null || (i.limit !== undefined && i.amount <= i.limit);
  return i.canApprove && within && i.checksOk && !i.needsPayChoice;
}
