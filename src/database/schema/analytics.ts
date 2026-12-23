import { date, index, jsonb, numeric, snakeCase, text, unique } from 'drizzle-orm/pg-core';
import { base, departmentEnum } from './common.js';

export const analytics = snakeCase.schema('analytics');

export const kpiSnapshots = analytics.table(
  'kpi_snapshots',
  { ...base(), business: departmentEnum().notNull(), metric: text().notNull(), date: date().notNull(), value: numeric({ mode: 'number' }).notNull(), dims: jsonb().notNull().default({}) },
  (t) => [index().on(t.companyId, t.metric, t.date), unique().on(t.companyId, t.business, t.metric, t.date, t.dims)],
);
