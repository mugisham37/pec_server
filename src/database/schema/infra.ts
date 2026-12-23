import { index, integer, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { ImportType } from '../../domain/import.js';
import { enumOf, base, indexes, ts } from './common.js';
import { users } from './identity.js';

export const infra = snakeCase.schema('infra');
export const importType = enumOf('import_type', ImportType.options);
export const importStatus = enumOf('import_status', ['mapping', 'checked', 'running', 'done', 'failed', 'undone']);

/**
 * Store of `@nestjs/idempotency`. Cross-company: no company_id, no RLS (keys are scoped per user).
 * The outbox lives in the `nest_outbox` schema, owned by `@nestjs/outbox` (see its custom migration).
 */
export const idempotencyRecords = infra.table(
  'idempotency_records',
  { key: text().primaryKey(), owner: text(), fingerprint: text().notNull(), response: jsonb(), expiresAt: ts().notNull() },
  (t) => [index().on(t.expiresAt)],
);

export const importJobs = infra.table(
  'import_jobs',
  { ...base(), type: importType().notNull(), fileName: text().notNull(), storageKey: text(), rowCount: integer().notNull().default(0), mapping: jsonb().notNull().default({}), results: jsonb(), previous: jsonb(), byId: uuid().notNull().references(() => users.id), undoUntil: ts(), status: importStatus().notNull().default('mapping'), headers: jsonb(), created: jsonb(), kept: jsonb(), error: text(), undoneAt: ts() },
  (t) => indexes(t),
);

export const importRows = infra.table(
  'import_rows',
  { ...base(), importJobId: uuid().notNull().references(() => importJobs.id, { onDelete: 'cascade' }), row: integer().notNull(), data: jsonb().notNull(), issues: jsonb(), createdType: text(), createdEntityId: uuid() },
  (t) => [...indexes(t), unique().on(t.importJobId, t.row)],
);

export const searchIndex = infra.table(
  'search_index',
  { ...base(), entityType: text().notNull(), entityId: uuid().notNull(), title: text().notNull(), body: text().notNull().default(''), href: text().notNull(), module: text().notNull(), departmentId: text() },
  (t) => [...indexes(t), unique().on(t.companyId, t.entityType, t.entityId)],
);

/** Cross-company: no company_id, no RLS. */
export const jobLocks = infra.table('job_locks', {
  name: text().primaryKey(),
  owner: text().notNull(),
  until: ts().notNull(),
});
