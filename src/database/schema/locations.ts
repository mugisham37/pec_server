import { sql } from 'drizzle-orm';
import { type AnyPgColumn, index, integer, jsonb, snakeCase, text, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { base, enumOf, indexes, ts } from './common.js';

export const locationsSchema = snakeCase.schema('locations');
export const LOCATION_KINDS = ['site', 'building', 'block', 'floor', 'unit', 'warehouse', 'shop', 'bin', 'venue', 'zone', 'section', 'row', 'seat', 'table', 'gate'] as const;
export const locationKind = enumOf('location_kind', LOCATION_KINDS);

/** Company-scoped tree; the company itself is the root (parentId null). */
export const locations = locationsSchema.table(
  'locations',
  {
    ...base(),
    parentId: uuid().references((): AnyPgColumn => locations.id),
    kind: locationKind().notNull(),
    name: text().notNull(),
    code: text(),
    capacity: integer(),
    attrs: jsonb().$type<Record<string, unknown>>().notNull().default({}),
    sort: integer().notNull().default(0),
    archivedAt: ts(),
  },
  (t) => [...indexes(t), index().on(t.companyId, t.kind), uniqueIndex('locations_code_idx').on(t.companyId, t.parentId, t.code).where(sql`archived_at is null and code is not null`)],
);
