import { sql } from 'drizzle-orm';
import { index, jsonb, snakeCase, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { base, enumOf, indexes, money, ts } from './common.js';
import { events, eventsSchema, tickets } from './events.js';

export const movementDir = enumOf('gate_direction', ['in', 'out']);

/**
 * Everything an event keeps besides tickets and money lines: guests, passes, artists, partners,
 * sponsors, rosters, permits, incidents, agents, ticket requests… One row per thing, `data` is
 * validated per kind (events/ops/kinds.ts).
 */
export const eventRecords = eventsSchema.table(
  'event_records',
  {
    ...base(),
    /** Null for company-wide records: agents and series. */
    eventId: uuid().references(() => events.id),
    kind: text().notNull(),
    title: text().notNull(),
    status: text().notNull(),
    partyId: uuid(),
    amount: money().notNull().default(0n),
    startsAt: ts(),
    endsAt: ts(),
    /** Bearer code for public links (guest RSVP, survey, keep-or-refund) and gate passes. */
    code: text(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [...indexes(t), index().on(t.companyId, t.kind, t.eventId), uniqueIndex().on(t.companyId, t.code).where(sql`code is not null`)],
);

/** Exits and re-entries (first admissions stay in check_ins); passes and guests use `recordId`. */
export const gateMovements = eventsSchema.table(
  'gate_movements',
  {
    ...base(),
    eventId: uuid().notNull().references(() => events.id),
    ticketId: uuid().references(() => tickets.id),
    recordId: uuid().references(() => eventRecords.id),
    dir: movementDir().notNull(),
    gate: text().notNull(),
    deviceId: text().notNull(),
    at: ts().notNull(),
  },
  (t) => [...indexes(t), index().on(t.eventId, t.at)],
);
