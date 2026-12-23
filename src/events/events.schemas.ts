import { z } from 'zod';
import { PaymentMethod } from '../domain/common.js';
import { Event, EventBudgetLine, EventStatus, TicketSale } from '../domain/events.js';
import { Money } from '../shared/money.js';
import { pageQuerySchema } from '../shared/pagination.js';

const date = z.iso.date();
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'must be HH:MM');
const text = (min: number, max: number) => z.string().trim().min(min).max(max);
export const uuid = z.uuid();
export const slugParam = z.string().max(120);
export const refParam = z.string().max(40);
const nonNegative = Money.schema.refine((v) => v >= 0n, "can't be negative");
const count = z.number().int().positive().max(1_000_000);

export const listQuery = z.object({
  status: EventStatus.optional(),
  /** Comma-separated, like the URL. */
  type: z.string().max(200).optional(),
  venue: z.string().max(500).optional(),
  from: date.optional(),
  to: date.optional(),
  q: z.string().trim().max(80).optional(),
  tab: z.enum(['all', 'upcoming', 'planning', 'completed', 'postponed', 'cancelled']).default('all'),
  alert: z.enum(['below_target']).optional(),
});
export const overviewQuery = z.object({ date, grain: z.enum(['month', 'quarter', 'year']).default('month') });
/** `channel`, `status` and `state` take comma-separated values, like the URL. */
export const salesQuery = pageQuerySchema.extend({ channel: z.string().max(100).optional(), status: z.string().max(100).optional(), q: z.string().trim().max(80).optional() });
export const attendeesQuery = pageQuerySchema.extend({ q: z.string().trim().max(80).optional(), status: z.enum(['valid', 'used', 'refunded', 'cancelled']).optional(), ticketTypeId: z.uuid().optional(), state: z.string().max(100).optional() });
export const linkableBillsQuery = pageQuerySchema.extend({ q: z.string().trim().max(80).optional() });
export const linkBillSchema = z.object({ budgetCategory: EventBudgetLine.shape.category.optional() });
export const priceQuery = z.object({ type: Event.shape.type });

export const basicsSchema = z.object({
  name: text(3, 120),
  type: Event.shape.type,
  venue: text(2, 120),
  date,
  time,
  endTime: time,
  capacity: count,
  description: z.string().max(4000).optional(),
});
const category = z.object({
  id: uuid.optional(),
  name: text(1, 60),
  price: nonNegative,
  quantity: count,
  salesStart: date,
  salesEnd: date,
  perks: z.string().max(500).optional(),
  description: z.string().max(500).optional(),
  maxPerOrder: count.optional(),
  inviteOnly: z.boolean().optional(),
  gate: z.string().trim().max(40).optional(),
});
/** PUT /events/:slug/setup/:step — the body carries only its step's field. */
export const setupSteps = {
  basics: basicsSchema,
  categories: z.object({ categories: z.array(category).max(30), free: z.boolean().optional() }),
  checkout: Event.shape.checkout.unwrap(),
  budget: z.object({ budget: z.partialRecord(EventBudgetLine.shape.category, nonNegative) }),
  income: z.object({
    income: z
      .array(z.object({ id: uuid.optional(), kind: z.enum(['sponsorship', 'vendor-fees']), label: text(2, 80), amount: nonNegative, count }))
      .max(50),
  }),
};
export const stepParam = z.enum(['basics', 'categories', 'checkout', 'budget', 'income']);

export const venueSchema = z.object({
  name: text(2, 120),
  address: z.string().max(300).optional(),
  capacity: count.optional(),
  gates: z.array(text(1, 40)).max(20).optional(),
});
export const venuePatch = venueSchema.partial();

export const duplicateSchema = z.object({ name: text(3, 120), date });
export const postponeSchema = z.object({ date, time, reason: text(3, 500) });
export const reasonSchema = z.object({ reason: text(3, 500) });
export const closeSchema = z.object({ reason: z.string().trim().max(1000).optional() });
export const messageSchema = z
  .object({ channel: z.enum(['sms', 'email']), message: text(1, 1000) })
  .refine((v) => v.channel === 'email' || v.message.length <= 160, { message: 'An SMS holds 160 characters.', path: ['message'] });
export const pauseSchema = z.object({ paused: z.boolean() });
export const quantitySchema = z.object({ extra: count });

export const orderSchema = z.object({
  lines: z
    .array(z.object({ ticketTypeId: uuid, qty: z.number().int().min(0).max(1000), seatIds: z.array(uuid).max(100).optional() }))
    .min(1)
    .max(30),
  buyerName: text(1, 120),
  buyerPhone: z.string().trim().max(30).optional(),
  buyerEmail: z.email().max(254).optional(),
  method: PaymentMethod,
  /** Promotion code and presale access code, as online. */
  code: z.string().trim().max(40).optional(),
  accessCode: z.string().trim().max(40).optional(),
  reference: z.string().trim().max(60).optional(),
  accountId: uuid.optional(),
  sms: z.boolean().optional(),
  comp: z.object({ reason: text(3, 300) }).optional(),
  note: z.string().trim().max(300).optional(),
});
export const markPaidSchema = z.object({ reference: text(4, 60), accountId: uuid.optional() });
export const buyerQuery = z.object({ phone: z.string().max(30) });

const scan = z.object({ code: text(4, 200), gate: text(1, 40), deviceId: text(1, 80) });
export const checkInSchema = scan.extend({ allowGate: z.boolean().optional() });
export const syncSchema = z.object({ scans: z.array(scan.extend({ at: z.iso.datetime({ offset: true }) })).min(1).max(500) });
export const sinceQuery = z.object({ since: z.iso.datetime({ offset: true }).optional() });

export const taskSchema = z.object({ title: text(3, 160), assigneeId: uuid, due: date });
export const taskDoneSchema = z.object({ done: z.boolean() });
export const receiptSchema = z.object({ billId: uuid, uploadKey: z.string().max(300), name: text(1, 200) });
export const documentSchema = z.object({ uploadKey: z.string().max(300), name: text(1, 200) });
export const reminderSchema = z.object({ billId: uuid, toUserId: uuid, message: text(1, 500) });
export const incomeSchema = z.object({ accountId: uuid.optional() });
export const lessonSchema = z.object({ text: text(3, 1000) });

export type Basics = z.output<typeof basicsSchema>;
export type OrderInput = z.output<typeof orderSchema>;
export type Scan = z.output<typeof scan> & { allowGate?: boolean };
