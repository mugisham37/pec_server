import { sql } from 'drizzle-orm';
import { bigint, check, date, index, integer, jsonb, numeric, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { base, money, ts } from './common.js';
import { leases, properties, realEstate, units } from './real-estate.js';

/** The columns every register has, whether it sits in the shared table or its own. */
const registerColumns = () => ({
  ...base(),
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
  /** Natural key that must not repeat (viewing slot, meter and day, …). */
  key: text(),
  data: jsonb().$type<Record<string, unknown>>().notNull().default({}),
});
type RegisterColumns = Record<keyof ReturnType<typeof registerColumns>, never>;

const common = (name: string, t: RegisterColumns) => [
  unique().on(t.companyId, t.ref),
  uniqueIndex(`${name}_key_idx`).on(t.companyId, t.key).where(sql`key is not null`),
  index().on(t.companyId, t.status, t.id),
  index().on(t.companyId, t.partyId),
  index().on(t.companyId, t.parentId),
  index().on(t.companyId, t.leaseId),
  index().on(t.companyId, t.propertyId),
];

/**
 * The smaller registers of plan §6.1 (leads, viewings, applications, notices, quotes, …): one table, told apart by
 * `kind`; kind-specific fields live in `data` and are validated by zod on the way in.
 */
export const rentalRecords = realEstate.table(
  'rental_records',
  { ...registerColumns(), kind: text().notNull() },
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

/* The billing and listing registers have their own tables: the same columns, plus typed columns generated from
 * `data` for constraints, indexes and reports. The register engine writes `data` only. */

export const listings = realEstate.table(
  'listings',
  {
    ...registerColumns(),
    market: text().generatedAlwaysAs(sql`data->>'kind'`),
    district: text().generatedAlwaysAs(sql`data->>'district'`),
    bedrooms: integer().generatedAlwaysAs(sql`(data->>'bedrooms')::int`),
  },
  (t) => [
    ...common('listings', t as never),
    index().on(t.companyId, t.status, t.market, t.district, t.amount),
    check('listings_market_check', sql`data->>'kind' in ('rent', 'sale')`),
    check('listings_price_check', sql`amount > 0`),
  ],
);

export const meters = realEstate.table(
  'meters',
  {
    ...registerColumns(),
    unitId: uuid().notNull().references(() => units.id),
    utility: text().generatedAlwaysAs(sql`data->>'type'`),
    number: text().generatedAlwaysAs(sql`data->>'number'`),
    rate: bigint({ mode: 'bigint' }).generatedAlwaysAs(sql`(data->>'rate')::bigint`),
  },
  (t) => [...common('meters', t as never), check('meters_type_check', sql`data->>'type' in ('electricity', 'water')`), check('meters_rate_check', sql`(data->>'rate')::bigint > 0`)],
);

export const meterReadings = realEstate.table(
  'meter_readings',
  {
    ...registerColumns(),
    parentId: uuid().notNull().references(() => meters.id),
    reading: numeric().generatedAlwaysAs(sql`(data->>'value')::numeric`),
    used: numeric().generatedAlwaysAs(sql`(data->>'used')::numeric`),
  },
  (t) => [...common('meter_readings', t as never), check('meter_readings_forward_check', sql`(data->>'value')::numeric >= (data->>'previous')::numeric`)],
);

export const chargePools = realEstate.table(
  'charge_pools',
  {
    ...registerColumns(),
    propertyId: uuid().notNull().references(() => properties.id),
    monthly: bigint({ mode: 'bigint' }).generatedAlwaysAs(sql`(data->>'monthly')::bigint`),
    split: text().generatedAlwaysAs(sql`data->>'split'`),
  },
  (t) => [...common('charge_pools', t as never), check('charge_pools_split_check', sql`data->>'split' in ('size', 'equal')`), check('charge_pools_monthly_check', sql`(data->>'monthly')::bigint >= 0`)],
);

export const billRuns = realEstate.table(
  'bill_runs',
  { ...registerColumns(), parentId: uuid().notNull().references(() => chargePools.id), period: text().generatedAlwaysAs(sql`data->>'period'`) },
  (t) => common('bill_runs', t as never),
);

export const paymentPlans = realEstate.table(
  'payment_plans',
  { ...registerColumns(), leaseId: uuid().notNull().references(() => leases.id), instalments: integer().generatedAlwaysAs(sql`(data->>'instalments')::int`) },
  (t) => [
    ...common('payment_plans', t as never),
    uniqueIndex('payment_plans_active_idx').on(t.companyId, t.leaseId).where(sql`status = 'active'`),
    check('payment_plans_instalments_check', sql`(data->>'instalments')::int between 2 and 24`),
    check('payment_plans_amount_check', sql`amount > 0`),
  ],
);

export const depositSettlements = realEstate.table(
  'deposit_settlements',
  { ...registerColumns(), leaseId: uuid().notNull().references(() => leases.id), held: bigint({ mode: 'bigint' }).generatedAlwaysAs(sql`(data->>'held')::bigint`) },
  (t) => [...common('deposit_settlements', t as never), check('deposit_settlements_refund_check', sql`amount >= 0 and amount <= (data->>'held')::bigint`)],
);

/** Register kind → its own table. Everything else is in `rentalRecords`. */
export const REGISTER_TABLES = {
  listings,
  meters,
  readings: meterReadings,
  'charge-pools': chargePools,
  'bill-runs': billRuns,
  'payment-plans': paymentPlans,
  settlements: depositSettlements,
};
