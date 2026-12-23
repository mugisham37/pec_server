import { boolean, index, integer, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import type { StoredValue } from './shop.js';
import { base, enumOf, indexes, money, ts } from './common.js';

export const commerce = snakeCase.schema('commerce');
export const sellableType = enumOf('sellable_type', ['variant', 'ticket-type']);
export const promoKind = enumOf('promo_kind', ['percent', 'amount', 'bxgy', 'bundle', 'free-delivery']);
export const redemptionStatus = enumOf('redemption_status', ['reserved', 'redeemed', 'released']);
export const holdKind = enumOf('hold_kind', ['stock', 'ticket', 'seat']);
export const holdStatus = enumOf('hold_status', ['active', 'converted', 'released', 'expired']);
export const checkoutStatus = enumOf('checkout_status', ['pending', 'paid', 'expired', 'failed', 'cod']);
export const checkoutKind = enumOf('checkout_kind', ['shop', 'ticket']);

export const priceLists = commerce.table(
  'price_lists',
  { ...base(), name: text().notNull(), active: boolean().notNull().default(true), startsAt: ts(), endsAt: ts(), priority: integer().notNull().default(0) },
  (t) => [...indexes(t), unique().on(t.companyId, t.name)],
);

export const priceListItems = commerce.table(
  'price_list_items',
  { ...base(), priceListId: uuid().notNull().references(() => priceLists.id, { onDelete: 'cascade' }), type: sellableType().notNull(), sellableId: uuid().notNull(), price: money().notNull(), minQty: integer().notNull().default(1) },
  (t) => [...indexes(t), unique().on(t.priceListId, t.type, t.sellableId, t.minQty)],
);

/** A list with no rows here applies to everyone. */
export const priceListParties = commerce.table(
  'price_list_parties',
  { ...base(), priceListId: uuid().notNull().references(() => priceLists.id, { onDelete: 'cascade' }), partyId: uuid().notNull() },
  (t) => [...indexes(t), unique().on(t.priceListId, t.partyId)],
);

export const promotions = commerce.table(
  'promotions',
  {
    ...base(),
    name: text().notNull(),
    /** Null = applies automatically. */
    code: text(),
    kind: promoKind().notNull(),
    /** percent: 1-100; amount: RWF off; bundle: price of one of each product. */
    value: money().notNull().default(0n),
    buyQty: integer(),
    getQty: integer(),
    scope: jsonb().$type<{ productIds?: string[]; categories?: string[]; eventIds?: string[]; ticketTypeIds?: string[] }>().notNull().default({}),
    minSpend: money(),
    limitPerParty: integer(),
    limitTotal: integer(),
    startsAt: ts(),
    endsAt: ts(),
    active: boolean().notNull().default(true),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.code)],
);

export const promotionRedemptions = commerce.table(
  'promotion_redemptions',
  { ...base(), promotionId: uuid().notNull().references(() => promotions.id), /** party id, or a keyed hash of a guest's phone */ buyerKey: text().notNull(), orderRef: text().notNull(), amount: money().notNull(), status: redemptionStatus().notNull().default('reserved') },
  (t) => [...indexes(t), index().on(t.promotionId, t.buyerKey), index().on(t.companyId, t.orderRef)],
);

/** Record of what Redis holds; `token` groups the lines of one cart. */
export const holds = commerce.table(
  'holds',
  { ...base(), token: text().notNull(), kind: holdKind().notNull(), /** variant, ticket type or seat location */ refId: uuid().notNull(), ticketTypeId: uuid(), eventId: uuid(), locationId: uuid(), qty: integer().notNull(), status: holdStatus().notNull().default('active'), expiresAt: ts().notNull(), orderRef: text() },
  (t) => [...indexes(t), index().on(t.companyId, t.token), index().on(t.companyId, t.refId, t.status), index().on(t.companyId, t.status, t.expiresAt)],
);

export const checkoutOrders = commerce.table(
  'checkout_orders',
  {
    ...base(),
    /** The shop order ref or ticket order ref. */
    orderRef: text().notNull(),
    kind: checkoutKind().notNull(),
    orderId: uuid().notNull(),
    token: text().notNull(),
    channel: text().notNull(),
    partyId: uuid(),
    amount: money().notNull(),
    intentId: text(),
    storedValue: jsonb().$type<StoredValue>(),
    status: checkoutStatus().notNull().default('pending'),
    expiresAt: ts().notNull(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.kind, t.orderRef), unique().on(t.companyId, t.token), index().on(t.companyId, t.status, t.expiresAt)],
);
