// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
import { z } from "zod";
import { Base, Id, IsoDate, IsoDateTime, Money, PaymentMethod, Ref, Slug } from "./common.js";

export const EventStatus = z.enum(["planning", "on-sale", "completed", "closed", "postponed", "cancelled"]);
export const Event = Base.extend({
  slug: Slug,
  name: z.string(),
  type: z.enum(["concert", "sport", "gala", "festival", "corporate", "conference"]),
  description: z.string(),
  venue: z.string(),
  startsAt: IsoDateTime,
  endsAt: IsoDateTime,
  organizerId: Id,
  team: z.array(Id),
  capacity: z.number().int().positive(),
  expectedAttendance: z.number().int().positive(),
  /** Workflow status; "sold out"/"slow sales" are derived from sales. */
  status: EventStatus,
  poster: z.string(),
  /** EVT-2026-0031. */
  ref: Ref.optional(),
  /** Door gates; the first is the main entrance. */
  gates: z.array(z.string()).optional(),
  /** Set when staff open the doors early; before it (and before doorsAt) scans say "not yet open". */
  doorsOpenedAt: IsoDateTime.optional(),
  checkout: z.object({ collectPhone: z.boolean(), refundsUntilHours: z.number().int().nonnegative().optional(), comps: z.number().int().nonnegative().optional(), showRemaining: z.boolean() }).optional(),
  /** Income besides tickets (sponsors, vendor stalls). */
  otherIncome: z.array(z.object({ id: Id, kind: z.enum(["sponsorship", "vendor-fees"]), label: z.string(), amount: Money.nonnegative(), count: z.number().int().positive(), received: z.boolean() })).optional(),
  lessons: z.array(z.object({ id: Id, authorId: Id, text: z.string(), at: IsoDateTime })).optional(),
  closedAt: IsoDateTime.optional(),
  closedBy: Id.optional(),
  closeReason: z.string().optional(),
  postponedFrom: IsoDateTime.optional(),
});
export type Event = z.infer<typeof Event>;

export const TicketType = Base.extend({
  eventId: Id,
  name: z.string(),
  /** VAT-inclusive. */
  price: Money.nonnegative(),
  quantity: z.number().int().positive(),
  salesStart: IsoDate,
  salesEnd: IsoDate,
  perks: z.string().optional(),
  description: z.string().optional(),
  maxPerOrder: z.number().int().positive().optional(),
  inviteOnly: z.boolean().optional(),
  /** Gate this category must enter by (VIP → "Gate 2"); any gate when unset. */
  gate: z.string().optional(),
  paused: z.boolean().optional(),
  /** Display order in the editor. */
  sort: z.number().int().optional(),
});
export type TicketType = z.infer<typeof TicketType>;

export const TicketSale = Base.extend({
  ref: Ref,
  eventId: Id,
  ticketTypeId: Id,
  qty: z.number().int().positive(),
  /** VAT-inclusive total = qty × price. */
  total: Money.nonnegative(),
  method: PaymentMethod,
  channel: z.enum(["box-office", "online", "momo-link", "corporate", "imported", "comp", "agent"]),
  /** One checkout = one order; a basket with two categories is two sales sharing it. */
  orderRef: Ref.optional(),
  reference: z.string().optional(),
  accountId: Id.optional(),
  note: z.string().optional(),
  buyerName: z.string(),
  buyerPhone: z.string().optional(),
  soldAt: IsoDateTime,
  sellerId: Id.optional(),
  /** "pending" = corporate bank transfer not yet received. */
  status: z.enum(["paid", "pending", "refunded"]),
  refundedAt: IsoDateTime.optional(),
  transactionId: Id.optional(),
});
export type TicketSale = z.infer<typeof TicketSale>;

export const Ticket = z.object({
  id: Id,
  code: z.string().min(6),
  saleId: Id,
  ticketTypeId: Id,
  eventId: Id,
  holder: z.string(),
  status: z.enum(["valid", "used", "cancelled", "refunded"]),
});
export type Ticket = z.infer<typeof Ticket>;

export const CheckIn = z.object({
  id: Id,
  ticketId: Id,
  eventId: Id,
  at: IsoDateTime,
  gate: z.string(),
  deviceId: z.string(),
  staffId: Id,
  offlineSynced: z.boolean(),
});
export type CheckIn = z.infer<typeof CheckIn>;

/** Planned spend per category. Actual cost is derived from bills linked to the event. */
export const EventBudgetLine = z.object({
  id: Id,
  eventId: Id,
  category: z.enum(["venue", "production", "marketing", "staffing", "catering", "logistics", "security"]),
  budgeted: Money.nonnegative(),
});
export type EventBudgetLine = z.infer<typeof EventBudgetLine>;

export const EventTask = Base.extend({
  eventId: Id,
  title: z.string(),
  assigneeId: Id,
  due: IsoDate,
  doneAt: IsoDateTime.optional(),
});
export type EventTask = z.infer<typeof EventTask>;
