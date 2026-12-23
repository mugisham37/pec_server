// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
import { z } from "zod";
import { Base, DepartmentId, EntityLink, Id, IsoDate, IsoDateTime, Money, PaymentMethod, Ref, Tin } from "./common.js";
import { RoleSlug } from "./people.js";

export const RequisitionStatus = z.enum([
  "draft",
  "pending-approval",
  "changes-requested",
  "approved",
  "rejected",
  "paid",
  "receipts-submitted",
  "reconciled",
  "cancelled",
]);
export type RequisitionStatus = z.infer<typeof RequisitionStatus>;

export const Requisition = Base.extend({
  ref: Ref,
  title: z.string(),
  purpose: z.string(),
  departmentId: DepartmentId,
  requesterId: Id,
  category: z.string(), // ledger code
  items: z.array(z.object({ description: z.string(), qty: z.number().int().positive(), unitPrice: Money.positive() })).min(1),
  payee: z.object({ name: z.string(), bank: z.string().optional(), accountMasked: z.string().optional(), tin: z.string().optional() }),
  link: EntityLink.optional(),
  neededBy: IsoDate,
  status: RequisitionStatus,
  approvedAmount: Money.optional(),
  payment: z.object({ accountId: Id, method: PaymentMethod, paidAt: IsoDateTime, transactionId: Id }).optional(),
  submittedAt: IsoDateTime.optional(),
  /** How the requester wants to be paid. */
  payMethod: z.enum(["bank", "momo", "cash"]).optional(),
  /** Quotes and supporting files (names only in the demo). */
  attachments: z.array(z.object({ id: Id, name: z.string(), sizeBytes: z.number().int().nonnegative() })).optional(),
  /** Rule that routed it, frozen at submit: later rule changes don't touch requests in progress. */
  route: z.object({ ruleId: Id, ruleName: z.string(), version: z.number().int() }).optional(),
  /** Last "return / ask info" or "request new receipt" message. */
  infoRequest: z.object({ message: z.string(), byId: Id, at: IsoDateTime }).optional(),
  /** S64: unused cash the requester says they sent back (Finance confirms it in S35). Counts towards receipt coverage. */
  cashReturnDeclared: z.object({ amount: Money.positive(), reference: z.string(), at: IsoDateTime }).optional(),
  /** Finance's reconciliation of receipts against the paid lines (S35). */
  reconcile: z
    .object({
      /** Actual spend per item line; undefined = same as paid. */
      actuals: z.array(Money.nonnegative().nullable()),
      /** Receipt ids accepted without an EBM number, with the reason. */
      accepted: z.array(z.object({ receiptId: Id, reason: z.string(), byId: Id })),
      returned: z.object({ amount: Money.positive(), accountId: Id, reference: z.string(), date: IsoDate, transactionId: Id }).optional(),
      completedAt: IsoDateTime.optional(),
      completedBy: Id.optional(),
    })
    .optional(),
});
export type Requisition = z.infer<typeof Requisition>;

export const Receipt = Base.extend({
  requisitionId: Id,
  amount: Money.positive(),
  date: IsoDate,
  vendor: z.string(),
  documentId: Id.optional(),
  status: z.enum(["submitted", "accepted", "rejected"]),
  /** Item line (index) this receipt covers. */
  line: z.number().int().nonnegative().optional(),
  /** RRA EBM receipt number; absent for handwritten receipts. */
  ebmNumber: z.string().optional(),
  /** What the receipt says, line by line (the accessible alternative to the photo). */
  text: z.array(z.string()).optional(),
  /** S64 capture fields. */
  tin: Tin.optional(),
  vat: Money.nonnegative().optional(),
  /** Same as ebmNumber when read from an EBM receipt (kept for the capture form). */
  ebm: z.string().optional(),
  source: z.enum(["scan", "upload"]).optional(),
  /** 0..1 confidence of the (simulated) reader. */
  readConfidence: z.number().min(0).max(1).optional(),
  /** "ebm" claimable VAT; "other" (handwritten, foreign) has no claimable VAT. */
  proofKind: z.enum(["ebm", "other"]).optional(),
});
export type Receipt = z.infer<typeof Receipt>;

export const ApprovalSubject = z.enum(["requisition", "bill", "payout", "purchase-order", "refund", "stock-write-off", "contract", "price-change", "tax-return", "commission-adjustment"]);
export type ApprovalSubject = z.infer<typeof ApprovalSubject>;

/** One IF clause of an approval rule. All clauses of a rule must match. */
export const RuleCondition = z.discriminatedUnion("field", [
  z.object({ field: z.literal("amount"), op: z.enum(["gt", "lte"]), value: Money.nonnegative() }),
  z.object({ field: z.literal("department"), op: z.literal("in"), value: z.array(DepartmentId).min(1) }),
  z.object({ field: z.literal("category"), op: z.literal("in"), value: z.array(z.string()).min(1) }),
  z.object({ field: z.literal("requesterRole"), op: z.literal("in"), value: z.array(RoleSlug).min(1) }),
]);
export type RuleCondition = z.infer<typeof RuleCondition>;

/**
 * Ordered rule for one flow (subject). The first enabled rule whose conditions all match
 * decides the steps; the fallback rule (no conditions, always last) catches the rest.
 */
export const ApprovalRule = z.object({
  id: Id,
  subject: ApprovalSubject,
  order: z.number().int().nonnegative(),
  name: z.string().min(1),
  enabled: z.boolean(),
  fallback: z.boolean(),
  conditions: z.array(RuleCondition),
  steps: z.array(RoleSlug).min(1),
  reminderHours: z.number().int().positive(),
  escalateHours: z.number().int().positive(),
  escalateTo: RoleSlug,
  requireRejectComment: z.boolean(),
  /** Ask for 2 quotes above this amount; null = never. */
  quotesAbove: Money.nonnegative().nullable(),
});
export type ApprovalRule = z.infer<typeof ApprovalRule>;

/** A published set of rules for one flow, with the change note (S37 history). */
export const ApprovalRuleVersion = z.object({
  id: Id,
  subject: ApprovalSubject,
  version: z.number().int().positive(),
  publishedAt: IsoDateTime,
  publishedBy: Id,
  note: z.string(),
  changes: z.array(z.string()),
  rules: z.array(ApprovalRule),
});
export type ApprovalRuleVersion = z.infer<typeof ApprovalRuleVersion>;

export const Approval = Base.extend({
  subject: z.object({ type: ApprovalSubject, id: Id, ref: z.string() }),
  title: z.string(),
  amount: Money.nonnegative(),
  departmentId: DepartmentId,
  requesterId: Id,
  step: z.number().int().min(1),
  approverRole: RoleSlug,
  approverId: Id.optional(),
  decision: z.enum(["pending", "approved", "rejected", "changes-requested", "skipped"]),
  comment: z.string().optional(),
  dueAt: IsoDateTime,
  decidedAt: IsoDateTime.optional(),
  delegateOf: Id.optional(),
});
export type Approval = z.infer<typeof Approval>;
