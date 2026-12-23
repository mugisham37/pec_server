// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/**
 * S61 payroll taxes: PAYE bands, RSSB (pension, maternity, occupational hazards), CBHI, WHT.
 * Whole RWF, half-up rounding per amount. Rates are versioned by `effectiveFrom`.
 */
import { z } from "zod";
import { daysBetween } from "./dates.js";
import { DepartmentId, Id, IsoDate, Money, Period } from "./common.js";
import { roundHalfUp } from "./rules.js";

export const PayeBand = z.object({
  upTo: Money.positive().nullable(),
  rate: z.number().min(0).max(1),
});
export type PayeBand = z.infer<typeof PayeBand>;

export const TaxRateVersion = z.object({
  id: Id,
  effectiveFrom: IsoDate,
  payeBands: z.array(PayeBand).min(1),
  pensionEE: z.number(),
  pensionER: z.number(),
  maternityEE: z.number(),
  maternityER: z.number(),
  /** Community-based health insurance, % of net pay, employee. */
  cbhi: z.number(),
  hazardsER: z.number(),
  vat: z.number(),
  wht: z.number(),
  /** Late-filing estimate shown on overdue returns (never added to the Pay amount). */
  latePenalty: z.number(),
  interestMonthly: z.number(),
  /** Rates someone still has to confirm (shown as a warning chip). */
  toConfirm: z.array(z.string()).optional(),
  note: z.string().optional(),
  createdAt: z.string(),
  createdBy: Id.optional(),
});
export type TaxRateVersion = z.infer<typeof TaxRateVersion>;

/** Gross = basic + allowances; every deduction is derived with `payrollLine()`. */
export const PayrollLine = z.object({
  id: Id,
  period: Period,
  userId: Id,
  departmentId: DepartmentId,
  basic: Money.nonnegative(),
  allowances: Money.nonnegative(),
  rssbNumber: z.string().optional(),
});
export type PayrollLine = z.infer<typeof PayrollLine>;

export const RW_PAYE_BANDS: PayeBand[] = [
  { upTo: 60_000, rate: 0 },
  { upTo: 100_000, rate: 0.1 },
  { upTo: 200_000, rate: 0.2 },
  { upTo: null, rate: 0.3 },
];

export const TAX_RATES_2026: TaxRateVersion = {
  id: "rates-2026-01",
  effectiveFrom: "2026-01-01",
  payeBands: RW_PAYE_BANDS,
  pensionEE: 0.06,
  pensionER: 0.06,
  maternityEE: 0.003,
  maternityER: 0.003,
  cbhi: 0.005,
  hazardsER: 0.02,
  vat: 0.18,
  wht: 0.15,
  latePenalty: 0.1,
  interestMonthly: 0.015,
  toConfirm: ["pensionEE", "pensionER"],
  note: "Pension 6% + 6% assumed for 2026. Confirm with Finance.",
  createdAt: "2026-01-02T09:00:00+02:00",
};

/** Monthly PAYE by marginal bands. 1,200,000 → 324,000. */
export function payeFor(
  gross: number,
  bands: readonly PayeBand[] = RW_PAYE_BANDS,
): number {
  let tax = 0;
  let floor = 0;
  for (const b of bands) {
    const top = b.upTo ?? Infinity;
    if (gross > floor) tax += (Math.min(gross, top) - floor) * b.rate;
    floor = top;
  }
  return roundHalfUp(tax);
}

/** Contiguous, ascending, last band open-ended. */
export function validateBands(bands: readonly PayeBand[]): string | undefined {
  if (!bands.length) return "Add at least one band.";
  for (let i = 0; i < bands.length - 1; i++) {
    const a = bands[i].upTo;
    const b = bands[i + 1].upTo;
    if (a === null) return "Only the last band can be open-ended.";
    if (b !== null && b <= a) return "Bands must go up in order.";
  }
  if (bands[bands.length - 1].upTo !== null)
    return "The last band must have no upper limit.";
  return undefined;
}

/** Version in force on `date` (latest effectiveFrom ≤ date). */
export function ratesAt(
  versions: readonly TaxRateVersion[],
  date: string,
): TaxRateVersion {
  const v = [...versions]
    .filter((x) => x.effectiveFrom <= date)
    .sort((a, b) => b.effectiveFrom.localeCompare(a.effectiveFrom))[0];
  if (!v) throw new Error(`No tax rates in force on ${date}`);
  return v;
}

export type PayrollCalc = {
  gross: number;
  paye: number;
  pensionEE: number;
  pensionER: number;
  maternityEE: number;
  maternityER: number;
  hazardsER: number;
  cbhi: number;
  /** Withheld from the employee: PAYE excluded. */
  rssbEmployee: number;
  /** Paid to RSSB: pension + maternity both sides, hazards, CBHI. */
  rssbTotal: number;
  net: number;
};
export function payrollLine(gross: number, r: TaxRateVersion): PayrollCalc {
  const paye = payeFor(gross, r.payeBands);
  const pensionEE = roundHalfUp(gross * r.pensionEE);
  const pensionER = roundHalfUp(gross * r.pensionER);
  const maternityEE = roundHalfUp(gross * r.maternityEE);
  const maternityER = roundHalfUp(gross * r.maternityER);
  const hazardsER = roundHalfUp(gross * r.hazardsER);
  const beforeCbhi = gross - paye - pensionEE - maternityEE;
  const cbhi = roundHalfUp(beforeCbhi * r.cbhi);
  const rssbEmployee = pensionEE + maternityEE + cbhi;
  return {
    gross,
    paye,
    pensionEE,
    pensionER,
    maternityEE,
    maternityER,
    hazardsER,
    cbhi,
    rssbEmployee,
    rssbTotal:
      pensionEE + pensionER + maternityEE + maternityER + hazardsER + cbhi,
    net: gross - paye - rssbEmployee,
  };
}
export const lineGross = (l: Pick<PayrollLine, "basic" | "allowances">) =>
  l.basic + l.allowances;

/** Sums of one period's lines. */
export function payrollTotals(
  lines: readonly Pick<PayrollLine, "basic" | "allowances">[],
  r: TaxRateVersion,
): PayrollCalc {
  const zero: PayrollCalc = {
    gross: 0,
    paye: 0,
    pensionEE: 0,
    pensionER: 0,
    maternityEE: 0,
    maternityER: 0,
    hazardsER: 0,
    cbhi: 0,
    rssbEmployee: 0,
    rssbTotal: 0,
    net: 0,
  };
  return lines.reduce((t, l) => {
    const c = payrollLine(lineGross(l), r);
    for (const k of Object.keys(t) as (keyof PayrollCalc)[]) t[k] += c[k];
    return t;
  }, zero);
}

/** WHT on a service payment to a supplier (15% default). */
export const whtFor = (amount: number, rate = TAX_RATES_2026.wht) =>
  roundHalfUp(amount * rate);

/**
 * Late-filing estimate for an unpaid return: penalty % once + interest per started month.
 * Shown as "Estimate"; never part of the Pay amount (RRA assesses it).
 */
export function latePenaltyEstimate(
  amount: number,
  dueDate: string,
  asOf: string,
  r: Pick<TaxRateVersion, "latePenalty" | "interestMonthly"> = TAX_RATES_2026,
): number {
  const days = daysBetween(dueDate, asOf);
  if (days <= 0 || amount <= 0) return 0;
  return (
    roundHalfUp(amount * r.latePenalty) +
    roundHalfUp(amount * r.interestMonthly * Math.ceil(days / 30))
  );
}

/** What the "Pay" button pays (the return amount) and the penalty estimate shown beside it. */
export function payBreakdown(amount: number, dueDate: string, asOf: string, r?: Pick<TaxRateVersion, "latePenalty" | "interestMonthly">) {
  return { pay: amount, penaltyEstimate: latePenaltyEstimate(amount, dueDate, asOf, r) };
}
