// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
import { z } from "zod";
import { Base, DepartmentId, EntityLink, Id, IsoDate, Money, PaymentMethod, Period, Ref, Slug, Tin } from "./common.js";

/** Balance is derived: openingBalance + transactions since openingDate. */
export const Account = Base.extend({
  slug: Slug,
  name: z.string(),
  kind: z.enum(["bank", "momo", "cash"]),
  institution: z.string(),
  numberMasked: z.string(),
  openingBalance: Money,
  openingDate: IsoDate,
  custodianId: Id.optional(),
});
export type Account = z.infer<typeof Account>;

export const LedgerAccount = z.object({
  code: z.string().regex(/^\d{4}$/),
  name: z.string(),
  type: z.enum(["income", "expense", "asset", "liability", "equity"]),
});
export type LedgerAccount = z.infer<typeof LedgerAccount>;

export const Transaction = Base.extend({
  ref: Ref,
  date: IsoDate,
  /** Always positive; direction gives the sign. */
  amount: Money.positive(),
  direction: z.enum(["in", "out"]),
  accountId: Id,
  ledgerCode: z.string(),
  departmentId: DepartmentId,
  method: PaymentMethod,
  description: z.string(),
  counterparty: z.string(),
  reference: z.string(),
  status: z.enum(["cleared", "pending", "void"]),
  source: EntityLink.optional(),
  /** Pairs the two legs of an internal transfer. */
  transferId: Id.optional(),
});
export type Transaction = z.infer<typeof Transaction>;

export const InvoiceLine = z.object({
  id: Id,
  description: z.string(),
  quantity: z.number().positive(),
  /** VAT-exclusive. */
  unitPrice: Money.nonnegative(),
  vat: z.enum(["standard", "zero", "exempt"]),
});
export const Invoice = Base.extend({
  ref: Ref,
  customer: z.object({ name: z.string(), tin: Tin.optional(), link: EntityLink.optional(), email: z.string().optional(), phone: z.string().optional(), address: z.string().optional() }),
  departmentId: DepartmentId,
  lines: z.array(InvoiceLine).min(1),
  issueDate: IsoDate,
  dueDate: IsoDate,
  /** Overdue is derived (issued and past due). */
  status: z.enum(["draft", "issued", "paid", "void"]),
  ebmNumber: z.string().optional(),
  paidAt: IsoDate.optional(),
  transactionId: Id.optional(),
  /** Channels used when issued. */
  sentVia: z.array(z.enum(["email", "sms"])).optional(),
  voidReason: z.string().optional(),
});
export type Invoice = z.infer<typeof Invoice>;

export const Bill = Base.extend({
  ref: Ref,
  supplierName: z.string(),
  supplierId: Id.optional(),
  /** Supplier's own invoice number. */
  supplierRef: z.string().optional(),
  departmentId: DepartmentId,
  ledgerCode: z.string(),
  description: z.string(),
  /** VAT-exclusive amount and input VAT. */
  net: Money.nonnegative(),
  vat: Money.nonnegative(),
  withholding: Money.nonnegative(),
  billDate: IsoDate,
  dueDate: IsoDate,
  /** draft = captured, waiting for review; void = rejected. */
  status: z.enum(["draft", "pending-approval", "approved", "paid", "void"]),
  source: EntityLink.optional(),
  ebmNumber: z.string().optional(),
  capturedFrom: z.enum(["email", "upload", "manual"]).optional(),
  scheduledFor: IsoDate.optional(),
  payFromAccountId: Id.optional(),
  rejectReason: z.string().optional(),
  paidAt: IsoDate.optional(),
  transactionId: Id.optional(),
});
export type Bill = z.infer<typeof Bill>;

export const Budget = Base.extend({
  fiscalYear: z.number().int(),
  departmentId: DepartmentId,
  /** Annual amount per expense ledger code; actuals are derived from transactions. */
  lines: z.array(z.object({ ledgerCode: z.string(), amount: Money.nonnegative() })),
  status: z.enum(["draft", "approved"]),
});
export type Budget = z.infer<typeof Budget>;

export const BankStatementLine = z.object({
  id: Id,
  accountId: Id,
  date: IsoDate,
  amount: Money, // signed
  description: z.string(),
  matchedTransactionId: Id.optional(),
});
export type BankStatementLine = z.infer<typeof BankStatementLine>;

export const Reconciliation = Base.extend({
  accountId: Id,
  period: Period,
  statementClosing: Money,
  status: z.enum(["in-progress", "reconciled"]),
  reconciledById: Id.optional(),
});
export type Reconciliation = z.infer<typeof Reconciliation>;

export const MonthClose = Base.extend({
  period: Period,
  checklist: z.array(z.object({ id: z.string(), label: z.string(), doneById: Id.optional(), doneAt: z.string().optional() })),
  status: z.enum(["open", "in-review", "locked"]),
  lockedById: Id.optional(),
  lockedAt: z.string().optional(),
  submittedById: Id.optional(),
  reopenReason: z.string().optional(),
});
export type MonthClose = z.infer<typeof MonthClose>;
