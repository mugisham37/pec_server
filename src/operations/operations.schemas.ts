import { z } from 'zod';
import { DepartmentId, PaymentMethod } from '../domain/common.js';
import { ApprovalRule, ApprovalSubject, RequisitionStatus } from '../domain/operations.js';
import { Money } from '../shared/money.js';
import { pageQuerySchema } from '../shared/pagination.js';

export const uuid = z.uuid();
export const ref = z.string().min(3).max(32);
export const subject = ApprovalSubject;
const isoDate = z.iso.date();
const text = (max: number) => z.string().trim().max(max);
const reason = (min: number) => z.string().trim().min(min).max(2000);
const reference = z.string().trim().min(4).max(80);
const unsigned = Money.schema.refine((v) => v >= 0n, 'must not be negative');

export const listQuery = pageQuerySchema.extend({
  scope: z.enum(['mine', 'department', 'all']).default('mine'),
  status: RequisitionStatus.optional(),
  department: DepartmentId.optional(),
  from: isoDate.optional(),
  to: isoDate.optional(),
  q: z.string().trim().max(80).optional(),
  /** Screen filters, comma-separated like the URL. */
  stage: z.string().max(20).optional(),
  dept: z.string().max(200).optional(),
  category: z.string().max(200).optional(),
  amount: z.string().max(60).optional(),
  with: z.string().max(400).optional(),
});
export type ListQuery = z.output<typeof listQuery>;

export const createSchema = z.object({ linked: z.string().regex(/^(event|property):[\w-]+$/).optional() });
export const draftPatch = z
  .object({
    title: z.string().max(200),
    purpose: z.string().max(1000),
    category: z.string().max(10),
    neededBy: isoDate,
    items: z.array(z.object({ description: z.string().max(300), qty: z.number().int().min(1).max(1_000_000), unitPrice: unsigned })).min(1).max(100),
    payee: z.object({ name: z.string().max(200), bank: text(100).optional(), accountMasked: text(40).optional(), tin: text(20).optional() }),
    link: z.object({ type: z.enum(['event', 'property', 'maintenance']), id: uuid }).nullable(),
    payMethod: z.enum(['bank', 'momo', 'cash']),
    attachments: z.array(z.object({ id: z.string().max(64), name: text(200), sizeBytes: z.number().int().nonnegative() })).max(20),
  })
  .partial();
export type DraftPatch = z.output<typeof draftPatch>;

export const returnSchema = z.object({ message: reason(5) });
export const paymentSchema = z.object({ accountId: uuid, method: PaymentMethod, date: isoDate, reference });
export type PaymentInput = z.output<typeof paymentSchema>;

export const uploadSchema = z.object({ mime: z.string().max(100), sizeBytes: z.number().int().positive() });
export const scanSchema = z.object({ uploadKey: z.string().max(300) });
export const receiptSchema = z.object({
  line: z.number().int().nonnegative(),
  vendor: z.string().trim().min(1, 'Say who issued the receipt.').max(200),
  amount: Money.schema,
  date: isoDate,
  tin: z.string().max(20).optional(),
  ebm: z.string().max(40).optional(),
  vat: unsigned.optional(),
  source: z.enum(['scan', 'upload']).default('upload'),
  readConfidence: z.number().min(0).max(1).optional(),
  proofKind: z.enum(['ebm', 'other']).optional(),
  uploadKey: z.string().max(300).optional(),
  fileName: text(200).optional(),
});
export type ReceiptInputBody = z.output<typeof receiptSchema>;
export const receiptBatchSchema = z.object({
  receipts: z
    .array(z.object({ line: z.number().int().nonnegative(), vendor: z.string().trim().min(1, 'Say who issued the receipt.').max(200), amount: Money.positive, date: isoDate, ebmNumber: text(40).optional(), fileName: text(200).optional() }))
    .min(1, 'Add at least one receipt.')
    .max(50),
});
export type ReceiptBatch = z.output<typeof receiptBatchSchema>;
export const declarationSchema = z.object({ amount: Money.positive, reference });
export const reminderSchema = z.object({ message: text(500).optional() });
export const actualSchema = z.object({ amount: unsigned.nullable() });
export const acceptSchema = z.object({ reason: reason(3) });
export const requestNewSchema = z.object({ receiptIds: z.array(uuid).min(1, 'Pick the receipt to replace.'), message: reason(5) });
export const rejectSchema = z.object({ reason: reason(5) });
export const cashReturnSchema = z.object({ amount: Money.positive, accountId: uuid, reference, date: isoDate });
export type CashReturn = z.output<typeof cashReturnSchema>;
export const topUpSchema = z.object({ accountId: uuid, method: PaymentMethod, reference, date: isoDate });
export type TopUp = z.output<typeof topUpSchema>;

export const inboxQuery = pageQuerySchema.extend({ tab: z.enum(['decide', 'open', 'decided', 'asked']).default('decide'), type: ApprovalSubject.optional() });
export type InboxQuery = z.output<typeof inboxQuery>;
/** What each web screen loads; `id` is a record (or approval) to include however old it is. */
export const contextQuery = z.object({ screen: z.enum(['home', 'inbox', 'requisition', 'rules']).default('inbox'), id: uuid.optional() });
export type ContextQuery = z.output<typeof contextQuery>;
export const batchSchema = z.object({ ids: z.array(uuid).min(1).max(50) });
export const publishSchema = z.object({ rules: z.array(ApprovalRule).min(1).max(30), note: z.string().max(500), changes: z.array(z.string().max(300)).max(50).default([]) });
export type PublishInput = z.output<typeof publishSchema>;

export const kpiQuery = z.object({ range: z.enum(['today', 'week', 'month']).default('week') });
export const daysQuery = z.object({ days: z.coerce.number().int().min(1).max(90).default(7) });
export const limitQuery = z.object({ limit: z.coerce.number().int().min(1).max(50).default(6) });
export const overviewQuery = z.object({ from: isoDate, to: isoDate, prevFrom: isoDate, prevTo: isoDate });
export const seriesQuery = z.object({ anchor: z.string().regex(/^\d{4}-(0[1-9]|1[0-2])$/), months: z.coerce.number().int().min(1).max(36).default(12) });
