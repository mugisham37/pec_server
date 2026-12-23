import { boolean, date, integer, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { DocType, NumberFormat } from '../../domain/settings.js';
import { enumOf, base, departmentEnum, indexes, ts } from './common.js';
import { users } from './identity.js';

export const org = snakeCase.schema('org');
export const docType = enumOf('doc_type', DocType.options);
export const numberReset = enumOf('number_reset', NumberFormat.shape.reset.options);

export const companyProfile = org.table(
  'company_profile',
  {
    ...base(),
    name: text().notNull(),
    tin: text().notNull(),
    fiscalYearStart: integer().notNull().default(1),
    address: text().notNull().default(''),
    legalName: text(),
    tradingName: text(),
    rdbCode: text(),
    vatRegistered: boolean().notNull().default(false),
    vatSince: date(),
    email: text(),
    phone: text(),
    logo: text(),
    booksStart: date(),
    taxes: jsonb(),
  },
  (t) => [...indexes(t), unique().on(t.companyId)],
);

export const departments = org.table(
  'departments',
  { ...base(), key: departmentEnum().notNull(), name: text().notNull(), headId: uuid().references(() => users.id), code: text(), colour: text(), archived: boolean().notNull().default(false) },
  (t) => [...indexes(t), unique().on(t.companyId, t.key)],
);

export const numberFormats = org.table(
  'number_formats',
  { ...base(), docType: docType().notNull(), label: text().notNull(), prefix: text().notNull(), sep: text().notNull().default('-'), year: text().notNull().default('YYYY'), pad: integer().notNull(), reset: numberReset().notNull().default('yearly') },
  (t) => [...indexes(t), unique().on(t.companyId, t.docType)],
);

/** Next ref: `UPDATE ... SET last = last + 1 RETURNING last` in the writing transaction. year 0 = never resets. */
export const numberCounters = org.table(
  'number_counters',
  { ...base(), docType: docType().notNull(), year: integer().notNull(), last: integer().notNull().default(0) },
  (t) => [...indexes(t), unique().on(t.companyId, t.docType, t.year)],
);

export const taxRateVersions = org.table(
  'tax_rate_versions',
  {
    ...base(),
    effectiveFrom: date().notNull(),
    /** Rates and PAYE bands: the TaxRateVersion domain type minus id/dates. */
    rates: jsonb().notNull(),
    note: text(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.effectiveFrom)],
);

export const setupState = org.table(
  'setup_state',
  { ...base(), steps: jsonb().notNull().default({}), completedAt: ts() },
  (t) => [...indexes(t), unique().on(t.companyId)],
);
