/** Company billing (S158). `platform` schema: cross-company, no RLS. */
import { boolean, date, jsonb, text, unique, uuid } from 'drizzle-orm/pg-core';
import { companies, money, pk, platform, stamps, ts } from './common.js';

export const platformSettings = platform.table('settings', { key: text().primaryKey(), value: jsonb().notNull(), updatedAt: ts().notNull().defaultNow() });

export const billingPlans = platform.table('plans', { code: text().primaryKey(), name: text().notNull(), monthly: money().notNull(), active: boolean().notNull().default(true), updatedAt: ts().notNull().defaultNow() });

export const companyInvoices = platform.table(
  'company_invoices',
  {
    id: pk(),
    companyId: uuid().notNull().references(() => companies.id),
    ...stamps(),
    ref: text().notNull().unique(),
    period: text().notNull(),
    plan: text().notNull(),
    amount: money().notNull(),
    dueOn: date().notNull(),
    /** issued | paid | void */
    status: text().notNull().default('issued'),
    paidAt: ts(),
    /** This invoice suspended the company: paying it (or voiding it) lets the company back in. */
    suspended: boolean().notNull().default(false),
  },
  (t) => [unique().on(t.companyId, t.period)],
);
