import { date, index, integer, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { base, enumOf, indexes, money, ts } from './common.js';
import { variants } from './ecommerce.js';
import { locations } from './locations.js';

export const stockSchema = snakeCase.schema('stock');
export const transferStatus = enumOf('stock_transfer_status', ['requested', 'dispatched', 'received', 'cancelled']);
export const countStatus = enumOf('stock_count_status', ['planned', 'counting', 'variance', 'posted', 'cancelled']);
export const serialStatus = enumOf('serial_status', ['in-stock', 'sold', 'removed']);

const variantRef = () => uuid().notNull().references(() => variants.id);
const locationRef = () => uuid().notNull().references(() => locations.id);

/** `onHand` = sum of this location's movements; `reserved` = units held by open checkouts. */
export const stockLevels = stockSchema.table(
  'stock_levels',
  { ...base(), variantId: variantRef(), locationId: locationRef(), onHand: integer().notNull().default(0), reserved: integer().notNull().default(0), avgCost: money().notNull().default(0n), reorderPoint: integer(), reorderQty: integer() },
  (t) => [...indexes(t), unique().on(t.variantId, t.locationId)],
);

export const stockTransfers = stockSchema.table(
  'stock_transfers',
  { ...base(), ref: text().notNull(), fromId: locationRef(), toId: locationRef(), status: transferStatus().notNull().default('requested'), note: text(), dispatchedAt: ts(), receivedAt: ts() },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const stockTransferLines = stockSchema.table(
  'stock_transfer_lines',
  { ...base(), transferId: uuid().notNull().references(() => stockTransfers.id, { onDelete: 'cascade' }), variantId: variantRef(), qty: integer().notNull(), unitCost: money(), receivedQty: integer() },
  (t) => indexes(t),
);

export const stockCounts = stockSchema.table(
  'stock_counts',
  { ...base(), ref: text().notNull(), locationId: locationRef(), status: countStatus().notNull().default('planned'), note: text(), approvedById: uuid(), postedAt: ts() },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const stockCountLines = stockSchema.table(
  'stock_count_lines',
  { ...base(), countId: uuid().notNull().references(() => stockCounts.id, { onDelete: 'cascade' }), variantId: variantRef(), expected: integer(), counted: integer() },
  (t) => [...indexes(t), unique().on(t.countId, t.variantId)],
);

export const batches = stockSchema.table(
  'batches',
  { ...base(), variantId: variantRef(), locationId: locationRef(), code: text().notNull(), expiresOn: date(), qty: integer().notNull().default(0) },
  (t) => [...indexes(t), unique().on(t.variantId, t.locationId, t.code), index().on(t.companyId, t.expiresOn)],
);

export const serials = stockSchema.table(
  'serials',
  { ...base(), variantId: variantRef(), locationId: uuid().references(() => locations.id), serial: text().notNull(), status: serialStatus().notNull().default('in-stock'), sourceId: uuid() },
  (t) => [...indexes(t), unique().on(t.companyId, t.variantId, t.serial)],
);
