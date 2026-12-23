import { EventBudgetLine } from '../domain/events.js';
import { z } from 'zod';
import { DepartmentId } from '../domain/common.js';
import { Money } from '../shared/money.js';
import { pageQuerySchema } from '../shared/pagination.js';

export const uuid = z.uuid();
export const ref = z.string().min(3).max(64);
export const date = z.iso.date();
export const period = z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/, 'must be YYYY-MM');
const text = z.string().trim().min(1).max(300);
const code = z.string().regex(/^\d{4}$/);
const nonNegative = Money.schema.refine((v) => v >= 0n, 'must not be negative');

export const ledgerAccountSchema = z.object({ code, name: text, type: z.enum(['asset', 'liability', 'equity', 'income', 'expense']) });
export const ledgerAccountPatch = z.object({ name: text });

export const accountSchema = z.object({
  name: text,
  kind: z.enum(['bank', 'momo', 'cash']),
  institution: text,
  numberMasked: z.string().trim().max(40),
  openingBalance: Money.schema,
  openingDate: date,
  custodianId: uuid.optional(),
});
export const setupAccountSchema = z.object({
  kind: z.enum(['bank', 'momo', 'cash']),
  name: z.string().trim().max(100),
  number: z.string().trim().max(40),
  institution: z.string().trim().max(100).optional(),
  openingBalance: Money.schema,
  overdrawn: z.boolean().optional(),
});
export const transferSchema = z.object({
  fromAccountId: uuid,
  toAccountId: uuid,
  amount: Money.positive,
  date: date.optional(),
  fee: nonNegative.optional(),
  purpose: text,
  reference: z.string().trim().max(60).optional(),
});

export const txQuery = pageQuerySchema.extend({
  view: z.enum(['all', 'income', 'expense', 'needs-category', 'unmatched']).default('all'),
  from: date.optional(),
  to: date.optional(),
  accountId: uuid.optional(),
  departmentId: DepartmentId.optional(),
  ledgerCode: code.optional(),
  q: z.string().trim().max(100).optional(),
});
export const matchSchema = z.object({ invoiceId: uuid });
export const categorySchema = z.object({ ledgerCode: code, departmentId: DepartmentId });
export const categoryUndoSchema = z.object({ ledgerCode: z.union([code, z.literal('')]), departmentId: DepartmentId });
export const counterSchema = z.object({ counterAccountId: uuid });
export const splitSchema = z.object({
  parts: z.array(z.object({ amount: Money.positive, ledgerCode: code, departmentId: DepartmentId, description: text.optional() })).min(2).max(20),
});

const customer = z.object({
  name: z.string().trim().max(200),
  tin: z.string().regex(/^\d{9}$/).optional(),
  link: z.object({ type: z.string().max(40), id: z.string().max(64) }).optional(),
  email: z.email().optional(),
  phone: z.string().max(30).optional(),
  address: z.string().max(300).optional(),
});
const invoiceLine = z.object({
  description: z.string().trim().max(300),
  quantity: z.number().positive().max(1_000_000),
  unitPrice: nonNegative,
  vat: z.enum(['standard', 'zero', 'exempt']).default('standard'),
});
export const invoiceSchema = z.object({
  customer,
  departmentId: DepartmentId,
  lines: z.array(invoiceLine).min(1).max(200),
  issueDate: date,
  dueDate: date,
});
export const invoicePatch = invoiceSchema.partial();
export const invoiceQuery = pageQuerySchema.extend({
  status: z.enum(['draft', 'issued', 'paid', 'void']).optional(),
  departmentId: DepartmentId.optional(),
  from: date.optional(),
  to: date.optional(),
  overdue: z.stringbool().optional(),
  q: z.string().trim().max(80).optional(),
  /** Status tab: "issued" includes overdue. */
  tab: z.enum(['all', 'draft', 'issued', 'overdue', 'paid', 'void']).default('all'),
});
export const issueSchema = z.object({ sentVia: z.array(z.enum(['email', 'sms'])).default([]) });
export const reasonSchema = z.object({ reason: text });
export const paymentSchema = z.object({ accountId: uuid, date: date.optional(), reference: z.string().trim().max(60).optional() });

const billFields = {
  supplierName: text,
  supplierRef: z.string().trim().max(60).optional(),
  departmentId: DepartmentId,
  ledgerCode: code,
  description: text,
  net: nonNegative,
  billDate: date,
  dueDate: date,
  ebmNumber: z.string().trim().max(40).optional(),
  payFromAccountId: uuid.optional(),
  /** Event budget line this cost counts against. */
  budgetCategory: EventBudgetLine.shape.category.optional(),
};
export const billSchema = z.object({ ...billFields, supplierId: uuid.optional(), vat: nonNegative.default(0n), withholding: nonNegative.default(0n) });
export const billPatch = z.object({ ...billFields, vat: nonNegative, withholding: nonNegative }).partial();
export const billQuery = pageQuerySchema.extend({ view: z.enum(['to-review', 'awaiting', 'approved', 'scheduled', 'paid', 'all']).default('all'), q: z.string().trim().max(80).optional(), departmentId: DepartmentId.optional(), from: date.optional(), to: date.optional() });
export const approveSchema = z.object({ payFrom: uuid.optional() });
export const approveManySchema = z.object({ ids: z.array(uuid).min(1).max(50) });
export const scheduleSchema = z.object({ date, accountId: uuid });

export const fyQuery = z.object({ fy: z.coerce.number().int().min(2000).max(2100) });
export const budgetChangeSchema = z.object({
  fiscalYear: z.number().int().min(2000).max(2100),
  departmentId: DepartmentId,
  type: z.enum(['increase', 'decrease', 'move']),
  fromCode: code.optional(),
  toCode: code,
  amount: Money.positive,
  reason: text,
});
export const budgetSchema = z.object({
  status: z.enum(['draft', 'approved']).default('draft'),
  lines: z.array(z.object({ ledgerCode: code, amount: nonNegative })).max(100),
});

export const statementSchema = z.object({
  period,
  statementClosing: Money.schema.optional(),
  /** A bank export instead of `lines`. */
  file: z.object({ format: z.enum(['csv', 'mt940']), content: z.string().max(1_000_000) }).optional(),
  /** Omit both to pull from the bank feed. */
  lines: z.array(z.object({ date, amount: Money.schema, description: text })).max(2000).optional(),
});
export const txIdSchema = z.object({ txId: uuid });
export const entrySchema = z.object({ ledgerCode: code, departmentId: DepartmentId });
export const startCloseSchema = z.object({ period });
export const taskSchema = z.object({ done: z.boolean() });
export const countSchema = z.object({ counted: nonNegative });

export const spanQuery = z.object({ from: date, to: date });
export const overviewQuery = spanQuery.extend({ prevFrom: date, prevTo: date });
export const pnlQuery = spanQuery.extend({ cmpFrom: date, cmpTo: date });
export const asOfQuery = z.object({ asOf: date.optional() });
export const balanceSheetQuery = z.object({ asOf: date.optional(), compareAsOf: date });
export const drillQuery = spanQuery.extend({ ledgerCode: code, column: z.enum(['real-estate', 'events', 'ecommerce', 'shared', 'total']).default('total') });
