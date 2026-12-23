import { sql } from 'drizzle-orm';
import { bigint, index, integer, pgEnum, snakeCase, text, timestamp, uuid } from 'drizzle-orm/pg-core';
import { DepartmentId, PaymentMethod } from '../../domain/common.js';
import { RoleSlug } from '../../domain/people.js';
import { uuidv7 } from '../../shared/ids.js';

/** Columns are snake_case in the database, camelCase in TypeScript. */
export const platform = snakeCase.schema('platform');

/** Whole RWF. */
export const money = () => bigint({ mode: 'bigint' });
export const ts = () => timestamp({ withTimezone: true });
export const pk = () => uuid().primaryKey().$defaultFn(() => uuidv7());

export const stamps = () => ({
  createdAt: ts().notNull().defaultNow(),
  updatedAt: ts()
    .notNull()
    .defaultNow()
    .$onUpdate(() => new Date()),
  createdBy: uuid(),
  /** Optimistic lock: repositories update `where version = :ifMatch` and increment it. */
  version: integer().notNull().default(1),
});

/** pgEnum that accepts zod's `.options` and keeps the literal union. */
export const enumOf = <T extends string>(name: string, values: readonly T[]) => pgEnum(name, values as unknown as [T, ...T[]]);

export const companyStatus = enumOf('company_status', ['active', 'suspended', 'archived']);
export const companies = platform.table('companies', {
  id: pk(),
  name: text().notNull(),
  slug: text().notNull().unique(),
  status: companyStatus().notNull().default('active'),
  suspendedAt: ts(),
  plan: text().notNull().default('standard'),
  ...stamps(),
});

/** Columns every company table carries. */
export const base = () => ({
  id: pk(),
  companyId: uuid()
    .notNull()
    .references(() => companies.id),
  ...stamps(),
});

export const departmentEnum = enumOf('department', DepartmentId.options);
export const roleEnum = enumOf('role_slug', RoleSlug.options);
export const paymentMethodEnum = enumOf('payment_method', PaymentMethod.options);

/**
 * (company_id, status, created_at) for lists, plus one index per `*Id` column (the FKs).
 * Use as `(t) => [...indexes(t), unique().on(...)]`.
 */
export function indexes(t: object) {
  const c = t as Record<string, never>;
  const list = 'status' in c ? [c.companyId, c.status, c.createdAt] : [c.companyId, c.createdAt];
  const fks = Object.keys(c).filter((k) => k.endsWith('Id') && k !== 'companyId');
  return [index().on(...(list as [never])), ...fks.map((k) => index().on(c[k]))];
}
export const openOnly = (status: string) => sql.raw(`status = '${status}'`);
