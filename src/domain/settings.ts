// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/** S57–S59 settings: company profile, numbering, per-user preferences, first-run setup. */
import { z } from "zod";
import { Id, IsoDate, IsoDateTime } from "./common.js";
import type { Company } from "./common.js";
import type { RoleSlug } from "./people.js";

/* ------------------------------------------------------------------ numbering (S57) */

export const DocType = z.enum(["requisition", "bill", "invoice", "rent-invoice", "rent-payment", "transaction", "purchase-order", "order", "return", "contract", "payout", "ticket", "lease", "sale", "commission", "stock-adjustment", "event", "maintenance", "stock-transfer", "stock-count"]);
export type DocType = z.infer<typeof DocType>;

export const NumberFormat = z.object({
  id: Id,
  docType: DocType,
  label: z.string(),
  prefix: z.string().regex(/^[A-Z]{2,4}$/),
  sep: z.enum(["-", "/", ""]),
  year: z.enum(["YYYY", "YY", "none"]),
  pad: z.number().int().min(1).max(8),
  reset: z.enum(["yearly", "never"]),
  /** Next number to issue; derived from the store when absent. */
  next: z.number().int().positive().optional(),
});
export type NumberFormat = z.infer<typeof NumberFormat>;

/** REQ-2026-0071. Numbers longer than the padding grow (9999 → 10000), never truncate. */
export function formatDocNumber(
  rule: Pick<NumberFormat, "prefix" | "sep" | "year" | "pad">,
  date: string,
  n: number,
): string {
  const y =
    rule.year === "YYYY"
      ? date.slice(0, 4)
      : rule.year === "YY"
        ? date.slice(2, 4)
        : "";
  return [rule.prefix, y, String(n).padStart(rule.pad, "0")]
    .filter(Boolean)
    .join(rule.sep);
}

/** Current formats, matching the refs already in the data so nothing changes. */
export const DEFAULT_NUMBER_FORMATS: NumberFormat[] = (
  [
    ["requisition", "Requisitions", "REQ", 4], ["bill", "Bills", "BILL", 4], ["invoice", "Invoices", "INV", 4],
    ["rent-invoice", "Rent invoices", "RI", 5], ["rent-payment", "Rent payments", "PAY", 5], ["transaction", "Transactions", "TX", 6],
    ["purchase-order", "Purchase orders", "PO", 4], ["order", "Shop orders", "ORD", 5], ["return", "Returns", "RET", 4],
    ["contract", "Contracts", "CTR", 4], ["payout", "Landlord payouts", "PO", 4], ["ticket", "Tickets", "TKT", 5],
    ["lease", "Leases", "LSE", 4], ["sale", "Property sales", "SAL", 4], ["commission", "Commissions", "COM", 4],
    ["stock-adjustment", "Stock adjustments", "ADJ", 4], ["maintenance", "Maintenance tickets", "MT", 4],
    ["stock-transfer", "Stock transfers", "TRF", 4], ["stock-count", "Stock counts", "CNT", 4],
    ["event", "Events", "EVT", 4],
  ] as const
).map(([docType, label, prefix, pad]) => ({
  id: `num-${docType}`,
  docType,
  label,
  prefix,
  sep: "-" as const,
  year: "YYYY" as const,
  pad,
  reset: "yearly" as const,
}));

/* ------------------------------------------------------------------ company profile + setup (S57, S59) */

export const SETUP_STEPS = [
  "company",
  "departments",
  "money",
  "taxes",
  "approvals",
  "invite",
] as const;
export type SetupStepId = (typeof SETUP_STEPS)[number];
export const REQUIRED_SETUP_STEPS: readonly SetupStepId[] = [
  "company",
  "departments",
];
export type SetupState = {
  completedAt?: string;
  steps: Partial<Record<SetupStepId, "todo" | "done" | "skipped">>;
};

/** First step still to do, or undefined when all are done or skipped. */
export function nextSetupStep(state: SetupState): SetupStepId | undefined {
  return SETUP_STEPS.find((s) => (state.steps[s] ?? "todo") === "todo");
}
/** Why setup can't be completed yet, or undefined. */
export function setupBlocker(state: SetupState): string | undefined {
  const missing = REQUIRED_SETUP_STEPS.filter((s) => state.steps[s] !== "done");
  return missing.length ? `Finish ${missing.join(" and ")} first.` : undefined;
}
/** §3: wizard shows after sign-in to admin/CEO only while setup isn't complete. */
export function needsSetup(
  user: { role: RoleSlug } | null | undefined,
  company: Pick<Company, "setup">,
): boolean {
  return (
    !!user &&
    (user.role === "system-admin" || user.role === "ceo") &&
    !company.setup?.completedAt
  );
}

/* ------------------------------------------------------------------ preferences (S58) */

export const NOTIFICATION_EVENTS = [
  "approval",
  "payment",
  "overdue",
  "deadline",
  "mention",
  "stock",
  "reminder",
  "security",
] as const;
export type NotificationEvent = (typeof NOTIFICATION_EVENTS)[number];
/** Security alerts can't be turned off in-app or by email. */
export const LOCKED_NOTIFICATION_EVENTS: readonly NotificationEvent[] = [
  "security",
];
const Channels = z.object({
  inApp: z.boolean(),
  email: z.boolean(),
  sms: z.boolean(),
});

export const UserPreferences = z.object({
  id: Id,
  userId: Id,
  notifications: z.record(z.enum(NOTIFICATION_EVENTS), Channels),
  digest: z.enum(["off", "daily", "weekly"]),
  quietHours: z.object({ from: z.string(), to: z.string() }).optional(),
  display: z.object({
    language: z.enum(["en", "fr", "rw"]),
    startPage: z.string().startsWith("/"),
    density: z.enum(["comfortable", "compact"]),
    reduceMotion: z.boolean(),
  }),
  outOfOffice: z
    .object({
      from: IsoDate,
      to: IsoDate,
      delegateId: Id,
      notifyRequesters: z.boolean(),
      message: z.string().optional(),
    })
    .optional(),
  /** S58 security bits the demo keeps per user (pec_server stores real hashes). */
  security: z
    .object({
      passwordChangedAt: IsoDateTime.optional(),
      backupCodes: z.array(z.string()).optional(),
    })
    .optional(),
  updatedAt: IsoDateTime,
});
export type UserPreferences = z.infer<typeof UserPreferences>;

export function defaultPreferences(
  user: { id: string; role: RoleSlug },
  at: string,
): UserPreferences {
  const money = ["ceo", "finance-manager", "accountant"].includes(user.role);
  const notifications = Object.fromEntries(
    NOTIFICATION_EVENTS.map((e) => [
      e,
      {
        inApp: true,
        email:
          e === "security" ||
          e === "approval" ||
          (money && (e === "deadline" || e === "payment")),
        sms: e === "security",
      },
    ]),
  ) as UserPreferences["notifications"];
  const startPage =
    user.role === "door-staff"
      ? "/events"
      : user.role === "department-staff"
        ? "/requisitions"
        : "/";
  return {
    id: `prf-${user.id}`,
    userId: user.id,
    notifications,
    digest: "daily",
    display: {
      language: "en",
      startPage,
      density: "comfortable",
      reduceMotion: false,
    },
    updatedAt: at,
  };
}

/** Is the user out of office on `date` (inclusive)? */
export const isAway = (
  p: Pick<UserPreferences, "outOfOffice"> | undefined,
  date: string,
) => !!p?.outOfOffice && p.outOfOffice.from <= date && date <= p.outOfOffice.to;
