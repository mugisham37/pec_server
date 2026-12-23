import { parties } from './parties.js';
import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, snakeCase, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { Event, EventBudgetLine, EventStatus, Ticket, TicketSale } from '../../domain/events.js';
import { enumOf, base, departmentEnum, indexes, money, paymentMethodEnum, ts } from './common.js';
import { accounts, transactions } from './finance.js';
import { users } from './identity.js';
import { locations } from './locations.js';

export const eventsSchema = snakeCase.schema('events');
export const eventStatus = enumOf('event_status', EventStatus.options);
export const eventType = enumOf('event_type', Event.shape.type.options);
export const saleChannel = enumOf('sale_channel', TicketSale.shape.channel.options);
export const saleStatus = enumOf('sale_status', TicketSale.shape.status.options);
export const ticketState = enumOf('ticket_status', Ticket.shape.status.options);
export const eventBudgetCategory = enumOf('event_budget_category', EventBudgetLine.shape.category.options);

export const venues = eventsSchema.table(
  'venues',
  { ...base(), name: text().notNull(), address: text(), capacity: integer(), gates: text().array(), locationId: uuid().references(() => locations.id) },
  (t) => [...indexes(t), unique().on(t.companyId, t.name)],
);

export const events = eventsSchema.table(
  'events',
  {
    ...base(),
    slug: text().notNull(),
    ref: text(),
    name: text().notNull(),
    type: eventType().notNull(),
    description: text().notNull().default(''),
    venue: text().notNull(),
    venueId: uuid().references(() => venues.id),
    departmentId: departmentEnum().notNull().default('events'),
    startsAt: ts().notNull(),
    endsAt: ts().notNull(),
    organizerId: uuid().notNull().references(() => users.id),
    team: uuid().array().notNull().default(sql`'{}'`),
    capacity: integer().notNull(),
    expectedAttendance: integer().notNull(),
    status: eventStatus().notNull().default('planning'),
    poster: text().notNull().default(''),
    gates: text().array(),
    doorsOpenedAt: ts(),
    checkout: jsonb(),
    /** Most shoppers buying at once; null = no waiting room. */
    waitingRoomSize: integer(),
    otherIncome: jsonb(),
    lessons: jsonb(),
    closedAt: ts(),
    closedBy: uuid().references(() => users.id),
    closeReason: text(),
    postponedFrom: ts(),
    /** Discarded drafts stay restorable for a while. */
    deletedAt: ts(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug), unique().on(t.companyId, t.ref), index().on(t.companyId, t.startsAt)],
);

const eventRef = () => uuid().notNull().references(() => events.id);

export const ticketTypes = eventsSchema.table(
  'ticket_types',
  {
    ...base(),
    eventId: eventRef(),
    name: text().notNull(),
    price: money().notNull(),
    quantity: integer().notNull(),
    salesStart: date().notNull(),
    salesEnd: date().notNull(),
    perks: text(),
    description: text(),
    maxPerOrder: integer(),
    inviteOnly: boolean().notNull().default(false),
    gate: text(),
    paused: boolean().notNull().default(false),
    sort: integer(),
  },
  (t) => [...indexes(t), unique().on(t.eventId, t.name)],
);

export const ticketSales = eventsSchema.table(
  'ticket_sales',
  {
    ...base(),
    ref: text().notNull(),
    eventId: eventRef(),
    ticketTypeId: uuid().notNull().references(() => ticketTypes.id),
    qty: integer().notNull(),
    total: money().notNull(),
    method: paymentMethodEnum().notNull(),
    channel: saleChannel().notNull(),
    orderRef: text(),
    reference: text(),
    accountId: uuid().references(() => accounts.id),
    note: text(),
    buyerName: text().notNull(),
    buyerPhone: text(),
    buyerEmail: text(),
    partyId: uuid().references(() => parties.id),
    soldAt: ts().notNull(),
    sellerId: uuid().references(() => users.id),
    status: saleStatus().notNull(),
    refundedAt: ts(),
    transactionId: uuid().references(() => transactions.id),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), index().on(t.eventId, t.soldAt), index().on(t.companyId, t.soldAt)],
);

export const tickets = eventsSchema.table(
  'tickets',
  {
    ...base(),
    code: text().notNull(),
    saleId: uuid().notNull().references(() => ticketSales.id),
    ticketTypeId: uuid().notNull().references(() => ticketTypes.id),
    eventId: eventRef(),
    holder: text().notNull(),
    /** Set once a ticket is transferred; otherwise the buyer of the sale owns it. */
    partyId: uuid('party_id'),
    phone: text(),
    status: ticketState().notNull().default('valid'),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.code)],
);

export const checkIns = eventsSchema.table(
  'check_ins',
  {
    ...base(),
    ticketId: uuid().notNull().references(() => tickets.id),
    eventId: eventRef(),
    at: ts().notNull(),
    gate: text().notNull(),
    deviceId: text().notNull(),
    staffId: uuid().notNull().references(() => users.id),
    offlineSynced: boolean().notNull().default(false),
    /** A later offline scan of an already admitted ticket. */
    conflict: boolean().notNull().default(false),
  },
  (t) => [...indexes(t), uniqueIndex('check_ins_one_admission_idx').on(t.ticketId).where(sql`not conflict`), index().on(t.eventId, t.at)],
);

export const eventBudgetLines = eventsSchema.table(
  'event_budget_lines',
  { ...base(), eventId: eventRef(), category: eventBudgetCategory().notNull(), budgeted: money().notNull() },
  (t) => [...indexes(t), unique().on(t.eventId, t.category)],
);

export const eventTasks = eventsSchema.table(
  'event_tasks',
  { ...base(), eventId: eventRef(), title: text().notNull(), assigneeId: uuid().notNull().references(() => users.id), due: date().notNull(), doneAt: ts(), workItemId: uuid() },
  (t) => indexes(t),
);
