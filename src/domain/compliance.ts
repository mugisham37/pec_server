// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
import { z } from "zod";
import { Base, EntityLink, Id, IsoDate, IsoDateTime, Money, Period, Ref } from "./common.js";

export const TaxType = z.enum(["vat", "paye", "wht", "cit", "cit-prepayment", "rssb"]);
export type TaxType = z.infer<typeof TaxType>;

export const TaxObligation = z.object({
  id: TaxType,
  name: z.string(),
  rateBps: z.number().int().nullable(),
  frequency: z.enum(["monthly", "quarterly", "yearly"]),
  /** Day of the month after the period when it's due (RRA). */
  dueDay: z.number().int(),
  appliesTo: z.string(),
});
export type TaxObligation = z.infer<typeof TaxObligation>;

/** Amount due for open returns is computed; filed returns keep the filed amount. */
export const TaxReturn = Base.extend({
  ref: Ref,
  type: TaxType,
  period: z.union([Period, z.string().regex(/^\d{4}(-Q[1-4])?$/)]),
  dueDate: IsoDate,
  status: z.enum(["draft", "filed", "paid"]),
  filedAmount: Money.optional(),
  filedAt: IsoDate.optional(),
  paidAt: IsoDate.optional(),
  acknowledgement: z.string().optional(),
  transactionId: Id.optional(),
  /** VAT: marked ready to file once the month is locked. */
  readyAt: IsoDate.optional(),
  note: z.string().max(300).optional(),
});
export type TaxReturn = z.infer<typeof TaxReturn>;

export const ContractCategory = z.enum(["lease", "landlord-management", "supplier", "event-venue", "employment", "service", "sponsorship"]);
export const Contract = Base.extend({
  ref: Ref,
  title: z.string(),
  category: ContractCategory,
  parties: z.array(z.object({ name: z.string(), link: EntityLink.optional() })).min(1),
  departmentId: z.enum(["real-estate", "events", "ecommerce", "finance", "admin"]),
  ownerId: Id,
  start: IsoDate,
  end: IsoDate.optional(),
  renewalDate: IsoDate.optional(),
  noticeDays: z.number().int().nonnegative(),
  value: Money.nonnegative(),
  paymentTerms: z.string(),
  /** Expiring/expired are derived from dates. */
  status: z.enum(["draft", "pending-approval", "active", "terminated"]),
  confidential: z.boolean(),
  /** Leaves the register but stays searchable. */
  archivedAt: IsoDateTime.optional(),
  /** "Let it end": no renewal; party notified before the end. */
  endingReason: z.string().max(300).optional(),
  endingDecidedAt: IsoDate.optional(),
  /** Renewal chain. */
  renewalOfId: Id.optional(),
  renewedById: Id.optional(),
  autoRenew: z.boolean().optional(),
  scope: z.string().max(500).optional(),
});
export type Contract = z.infer<typeof Contract>;

export const DocumentFolder = z.enum(["contracts", "receipts", "invoices", "property", "events", "tax", "hr", "company"]);
export const Document = Base.extend({
  name: z.string(),
  folder: DocumentFolder,
  mime: z.enum(["application/pdf", "image/jpeg", "image/png", "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", "application/vnd.openxmlformats-officedocument.wordprocessingml.document"]),
  sizeBytes: z.number().int().positive(),
  version: z.number().int().positive(),
  uploaderId: Id,
  uploadedAt: IsoDateTime,
  link: EntityLink.optional(),
  locked: z.boolean(),
  confidential: z.boolean(),
  /** Free tags (S52); seed files derive defaults from their folder. */
  tags: z.array(z.string().min(1).max(30)).optional(),
});
export type Document = z.infer<typeof Document>;
