import { z } from 'zod';
import { DepartmentId } from '../domain/common.js';
import { ContractCategory, TaxType } from '../domain/compliance.js';
import { Money } from '../shared/money.js';
import { pageQuerySchema } from '../shared/pagination.js';

const date = z.iso.date();
const uploadKey = z.string().min(1).max(300);
const note = z.string().trim().max(300);
const unsigned = z.string().regex(/^\d{1,15}$/, 'must be whole RWF as a digit string').transform((s) => BigInt(s));

export const uuidParam = z.uuid();
export const refParam = z.string().min(1).max(60);
export const monthParam = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/);
export const vatPeriodParam = z.string().regex(/^\d{4}-(0[1-9]|1[0-2]|Q[1-4])$/);

/* taxes */
export const returnsQuery = pageQuerySchema.extend({
  /** One type or several, comma separated (`paye,rssb`). */
  type: z.string().transform((v) => v.split(',')).pipe(z.array(TaxType)).optional(),
  status: z.enum(['draft', 'filed', 'paid']).optional(),
  year: z.coerce.number().int().min(2000).max(2100).optional(),
  q: z.string().trim().max(100).optional(),
  /** Unpaid and due within this many days (overdue included). */
  dueWithin: z.coerce.number().int().min(0).max(366).optional(),
});
export const calendarSchema = z.object({ year: z.number().int().min(2000).max(2100) });
export const fileReturnSchema = z.object({
  filedAt: date,
  reference: z.string().trim().min(1, 'Enter the RRA acknowledgement number').max(100),
  amount: unsigned,
  ackUploadKey: uploadKey,
  paidNow: z.boolean().default(false),
  accountId: z.uuid().optional(),
  note: note.optional(),
});
export const payReturnSchema = z.object({ accountId: z.uuid(), receiptUploadKey: uploadKey });
export const ebmRequestSchema = z.object({ vendors: z.array(z.string().trim().min(1).max(200)).min(1).max(100), message: z.string().trim().min(1).max(1000) });
export const approvalNoteSchema = z.object({ note: note.optional() });
export const payeFileSchema = z.object({ reference: z.string().trim().min(1, 'Enter the RRA reference').max(100), filedAt: date, ackUploadKey: uploadKey });
export const accountSchema = z.object({ accountId: z.uuid() });

/* payroll */
export const payrollLinesSchema = z.object({
  lines: z
    .array(z.object({ userId: z.uuid(), basic: unsigned, allowances: unsigned.default(0n), departmentId: DepartmentId.optional(), rssbNumber: z.string().max(20).optional() }))
    .min(1)
    .max(1000),
});
export const rssbSchema = z.object({
  rssbNumber: z
    .string()
    .transform((s) => s.replace(/\s/g, '').toUpperCase())
    .pipe(z.string().regex(/^[A-Z0-9]{6,12}$/, 'RSSB numbers are 6–12 letters or digits.')),
});

/* contracts */
const contractFields = z.object({
  title: z.string().trim().min(3, 'Give the contract a title').max(200),
  category: ContractCategory,
  party: z.string().trim().min(1, 'Who is the other party?').max(200),
  departmentId: DepartmentId,
  ownerId: z.uuid(),
  start: date,
  end: date.optional(),
  value: unsigned,
  paymentTerms: z.string().trim().min(1, 'Describe how payment works').max(500),
  noticeDays: z.number().int().min(0).max(365),
  scope: z.string().trim().max(500).optional(),
});
const endAfterStart = (v: { start?: string; end?: string }) => !v.start || !v.end || v.end >= v.start;
export const contractSchema = contractFields.refine(endAfterStart, { message: 'End date must be after the start', path: ['end'] });
export const contractPatchSchema = contractFields.omit({ departmentId: true, ownerId: true }).partial().refine(endAfterStart, { message: 'End date must be after the start', path: ['end'] });
export const contractsQuery = pageQuerySchema.extend({
  q: z.string().trim().max(100).optional(),
  status: z.enum(['active', 'expiring', 'awaiting', 'expired', 'draft', 'pending-approval', 'terminated', 'archived']).optional(),
  ownerId: z.uuid().optional(),
  tab: z.enum(['leases', 'landlords', 'suppliers', 'venues', 'sponsorships', 'other']).optional(),
  category: ContractCategory.optional(),
  departmentId: DepartmentId.optional(),
  expiringDays: z.coerce.number().int().min(1).max(730).optional(),
  archived: z.stringbool().default(false),
});
export const archiveSchema = z.object({ archived: z.boolean() });
export const ownerSchema = z.object({ ownerId: z.uuid() });
export const letEndSchema = z.object({ reason: note.default('') });
export const renewalSchema = z.object({ monthly: Money.positive, start: date, months: z.number().int().min(1).max(60) });
export const contractDocumentSchema = z.object({ uploadKey, name: z.string().trim().min(1).max(200) });
export const runNoteSchema = z.object({ note: note.optional() });
export const runDecisionSchema = z.object({ approve: z.boolean(), note: note.optional() });
export const payrollPaySchema = z.object({ method: z.enum(['momo', 'airtel', 'bank', 'cash']), accountId: z.uuid(), lineIds: z.array(z.uuid()).max(1000).optional(), reference: z.string().trim().min(4).max(60).optional() });
export const yearParam = z.coerce.number().int().min(2000).max(2100);
export const propertyTaxSchema = z.object({ propertyId: z.uuid(), year: z.number().int().min(2000).max(2100), assessedValue: unsigned, rateBps: z.number().int().min(0).max(10_000), dueDate: date, paidAt: date.nullish(), reference: z.string().trim().max(60).nullish() });
