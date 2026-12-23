import { sql } from 'drizzle-orm';
import { date, index, jsonb, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { base, money, ts } from './common.js';
import { realEstate } from './real-estate.js';

/**
 * The real-estate registers of plan §6.1 (listings, viewings, applications, notices, meters, quotes, …):
 * one shape, told apart by `kind`; kind-specific fields live in `data` and are validated by zod on the way in.
 * shortcut: a kind that needs its own constraints or heavy reporting gets its own table.
 */
export const rentalRecords = realEstate.table(
  'rental_records',
  {
    ...base(),
    kind: text().notNull(),
    ref: text().notNull(),
    status: text().notNull(),
    propertyId: uuid(),
    unitId: uuid(),
    leaseId: uuid(),
    /** Column `party_id`, so merging parties moves it. */
    partyId: uuid('party_id'),
    parentId: uuid(),
    assigneeId: uuid(),
    amount: money(),
    dueOn: date(),
    at: ts(),
    /** Natural key that must not repeat within a kind (viewing slot, meter and month, …). */
    key: text(),
    data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
  },
  (t) => [
    unique().on(t.companyId, t.kind, t.ref),
    uniqueIndex('rental_records_key_idx').on(t.companyId, t.kind, t.key).where(sql`key is not null`),
    index().on(t.companyId, t.kind, t.status, t.id),
    index().on(t.companyId, t.partyId),
    index().on(t.companyId, t.parentId),
    index().on(t.companyId, t.leaseId),
    index().on(t.companyId, t.propertyId),
  ],
);
