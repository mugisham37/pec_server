// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
import { z } from "zod";

/** Opaque record id, e.g. "usr-patrick". */
export const Id = z.string().min(1);
/** Human reference shown to users, e.g. INV-2026-0412, REQ-2026-0091. */
export const Ref = z.string().regex(/^[A-Z]{2,4}-\d{4}(-\d{2,6})?$/);
/** URL slug for named entities. */
export const Slug = z.string().regex(/^[a-z0-9]+(?:-[a-z0-9]+)*$/);
/** Whole Rwandan francs. Money is RWF only (no currency field). */
export const Money = z.number().int();
/** Calendar date in Africa/Kigali, "2026-12-21". */
export const IsoDate = z.string().regex(/^\d{4}-\d{2}-\d{2}$/);
/** Instant with offset, "2026-12-21T09:30:00+02:00". */
export const IsoDateTime = z.string().regex(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(:\d{2})?(\.\d+)?(Z|[+-]\d{2}:\d{2})$/);
/** Month period, "2026-12". */
export const Period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const Phone = z.string().regex(/^\+250 ?7\d{2} ?\d{3} ?\d{3}$/);
/** Rwanda Revenue Authority TIN: 9 digits. */
export const Tin = z.string().regex(/^\d{9}$/);

export const DepartmentId = z.enum(["real-estate", "events", "ecommerce", "finance", "admin"]);
export type DepartmentId = z.infer<typeof DepartmentId>;
/** Departments that own business operations (managers/staff are scoped to one). */
export const OperatingDepartment = z.enum(["real-estate", "events", "ecommerce"]);
export type OperatingDepartment = z.infer<typeof OperatingDepartment>;

export const PaymentMethod = z.enum(["momo", "airtel", "bank", "card", "cash"]);
export type PaymentMethod = z.infer<typeof PaymentMethod>;

/** Fields every stored record carries. */
export const Base = z.object({
  id: Id,
  createdAt: IsoDateTime,
  createdBy: Id.optional(),
});

/** Polymorphic pointer to another record. */
export const EntityLink = z.object({ type: z.string().min(1), id: Id });
export type EntityLink = z.infer<typeof EntityLink>;

export const Contact = z.object({
  phone: Phone.optional(),
  email: z.email().optional(),
});

export const Company = Base.extend({
  /** Trading name shown in the app ("PEC Ltd"). */
  name: z.string(),
  tin: Tin,
  fiscalYearStart: z.number().int().min(1).max(12),
  address: z.string(),
  legalName: z.string().optional(),
  tradingName: z.string().optional(),
  /** RDB company code. */
  rdbCode: z.string().optional(),
  vatRegistered: z.boolean().optional(),
  vatSince: IsoDate.optional(),
  email: z.email().optional(),
  phone: Phone.optional(),
  /** Data URL or /public path. */
  logo: z.string().optional(),
  /** First day the books in PEC cover; opening balances are dated here. */
  booksStart: IsoDate.optional(),
  /** S59 taxes step: which payroll taxes PEC prepares, VAT filing rhythm and the RSSB employer number. */
  taxes: z
    .object({
      paye: z.boolean(),
      wht: z.boolean(),
      vatFiling: z.enum(["monthly", "quarterly"]).optional(),
      rssbNumber: z.string().optional(),
    })
    .optional(),
  /** S59 first-run wizard. Empty completedAt shows the wizard to admin/CEO. */
  setup: z
    .object({
      completedAt: IsoDateTime.optional(),
      steps: z.record(z.string(), z.enum(["todo", "done", "skipped"])),
    })
    .optional(),
});
export type Company = z.infer<typeof Company>;

export const Department = Base.extend({
  id: DepartmentId,
  name: z.string(),
  /** Manager (S57 "manager"). */
  headId: Id.optional(),
  code: z.string().optional(),
  /** Token name from the chart palette, e.g. "chart-1". */
  colour: z.string().optional(),
  /** Archived departments are hidden from pickers; archive only with no open records. */
  archived: z.boolean().optional(),
});
export type Department = z.infer<typeof Department>;
