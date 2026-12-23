import { boolean, date, integer, jsonb, text, unique, uuid } from 'drizzle-orm/pg-core';
import { commerce } from './commerce.js';
import { base, indexes, money, ts } from './common.js';
import { products } from './ecommerce.js';

/** Retail tables (plan §6.3). They live in `commerce` so no new schema grants are needed. */

export const shopCategories = commerce.table(
  'shop_categories',
  { ...base(), name: text().notNull(), slug: text().notNull(), parentId: uuid() },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug)],
);

export const reviews = commerce.table(
  'reviews',
  { ...base(), productId: uuid().notNull().references(() => products.id), partyId: uuid().notNull(), name: text().notNull(), rating: integer().notNull(), body: text().notNull().default(''), status: text().$type<'pending' | 'approved' | 'rejected'>().notNull().default('pending') },
  (t) => [...indexes(t), unique().on(t.productId, t.partyId)],
);

export const deliveryZones = commerce.table(
  'delivery_zones',
  { ...base(), name: text().notNull(), fee: money().notNull(), slots: jsonb().$type<string[]>().notNull().default([]), active: boolean().notNull().default(true) },
  (t) => [...indexes(t), unique().on(t.companyId, t.name)],
);

export type DeliveryProof = { photoKey?: string; signature?: string; lat?: number; lng?: number; receivedBy?: string; at: string };
export const deliveries = commerce.table(
  'deliveries',
  {
    ...base(),
    orderId: uuid().notNull(),
    orderRef: text().notNull(),
    riderId: uuid(),
    sequence: integer().notNull().default(0),
    /** Handover code: the customer's OTP for delivery, the pickup code for click-and-collect. */
    code: text().notNull(),
    status: text().$type<'assigned' | 'out' | 'delivered' | 'failed'>().notNull().default('assigned'),
    proof: jsonb().$type<DeliveryProof>(),
    codCollected: money(),
    handoverId: uuid(),
    courierRef: text(),
    note: text(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.orderId)],
);

export const codHandovers = commerce.table(
  'cod_handovers',
  { ...base(), riderId: uuid().notNull(), expected: money().notNull(), received: money().notNull() },
  (t) => indexes(t),
);

/** Points and card amounts spent on one online order; kept so expiry or cancelling can give them back. */
export type StoredValue = { partyId?: string; points: number; cards: { id: string; code: string; amount: string }[] };

/** One row per company. */
export const shopSettings = commerce.table(
  'shop_settings',
  { ...base(), countVarianceLimit: money().notNull().default(100_000n), courierUrl: text(), courierKey: text() },
  (t) => [...indexes(t), unique().on(t.companyId)],
);

/** Gift cards and store credit. The liability sits in ledger account 2620. */
export const giftCards = commerce.table(
  'gift_cards',
  { ...base(), code: text().notNull(), kind: text().$type<'gift' | 'credit'>().notNull().default('gift'), initial: money().notNull(), balance: money().notNull(), partyId: uuid(), expiresOn: date() },
  (t) => [...indexes(t), unique().on(t.companyId, t.code)],
);

export const loyaltyEntries = commerce.table(
  'loyalty_entries',
  { ...base(), partyId: uuid().notNull(), points: integer().notNull(), reason: text().notNull(), orderRef: text() },
  (t) => [...indexes(t), unique().on(t.companyId, t.orderRef, t.reason)],
);

export const posShifts = commerce.table(
  'pos_shifts',
  { ...base(), cashierId: uuid().notNull(), openingFloat: money().notNull(), counted: money(), expected: money(), closedAt: ts(), status: text().$type<'open' | 'closed'>().notNull().default('open') },
  (t) => indexes(t),
);

export type Tender = { method: 'cash' | 'momo' | 'airtel' | 'card' | 'bank' | 'gift-card' | 'points'; amount: string; reference?: string };
export const posSales = commerce.table(
  'pos_sales',
  {
    ...base(),
    shiftId: uuid().notNull().references(() => posShifts.id),
    /** Made by the till; a resend of a queued offline sale returns the first result. */
    clientId: text().notNull(),
    orderId: uuid().notNull(),
    orderRef: text().notNull(),
    total: money().notNull(),
    tenders: jsonb().$type<Tender[]>().notNull(),
    ebmNumber: text(),
    ebmAt: ts(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.clientId)],
);

export const posDiscounts = commerce.table(
  'pos_discounts',
  { ...base(), shiftId: uuid().notNull().references(() => posShifts.id), amount: money().notNull(), reason: text().notNull(), status: text().$type<'pending' | 'approved' | 'rejected' | 'used'>().notNull().default('pending'), decidedById: uuid() },
  (t) => indexes(t),
);

export const businessAccounts = commerce.table(
  'business_accounts',
  { ...base(), customerId: uuid().notNull(), creditLimit: money().notNull(), termsDays: integer().notNull().default(30) },
  (t) => [...indexes(t), unique().on(t.companyId, t.customerId)],
);

export type QuoteLine = { variantId: string; qty: number; unitPrice: string };
export const quotes = commerce.table(
  'quotes',
  { ...base(), ref: text().notNull(), customerId: uuid().notNull(), lines: jsonb().$type<QuoteLine[]>().notNull(), total: money().notNull(), validUntil: date().notNull(), status: text().$type<'sent' | 'accepted' | 'declined' | 'converted'>().notNull().default('sent'), orderRef: text() },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const claims = commerce.table(
  'claims',
  { ...base(), ref: text().notNull(), orderId: uuid().notNull(), orderRef: text().notNull(), kind: text().$type<'exchange' | 'warranty' | 'repair'>().notNull(), note: text().notNull(), serial: text(), status: text().$type<'open' | 'in-progress' | 'resolved' | 'rejected'>().notNull().default('open'), resolution: text(), replacementRef: text(), /** Owed to the customer when the replacement is cheaper. */ refundDue: money() },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export type RfqLine = { variantId: string; qty: number };
export const rfqs = commerce.table(
  'rfqs',
  { ...base(), ref: text().notNull(), lines: jsonb().$type<RfqLine[]>().notNull(), supplierIds: jsonb().$type<string[]>().notNull(), closesOn: date().notNull(), status: text().$type<'open' | 'awarded' | 'cancelled'>().notNull().default('open'), poRef: text() },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const rfqQuotes = commerce.table(
  'rfq_quotes',
  { ...base(), rfqId: uuid().notNull().references(() => rfqs.id, { onDelete: 'cascade' }), supplierId: uuid().notNull(), total: money().notNull(), unitCosts: jsonb().$type<Record<string, string>>().notNull().default({}), leadDays: integer().notNull(), note: text() },
  (t) => [...indexes(t), unique().on(t.rfqId, t.supplierId)],
);

export const supplierInvoices = commerce.table(
  'supplier_invoices',
  { ...base(), purchaseOrderId: uuid().notNull(), supplierId: uuid().notNull(), number: text().notNull(), net: money().notNull(), billedOn: date().notNull(), ordered: money().notNull(), received: money().notNull(), status: text().$type<'matched' | 'exception' | 'accepted'>().notNull() },
  (t) => [...indexes(t), unique().on(t.companyId, t.supplierId, t.number)],
);

export const poConfirmations = commerce.table(
  'po_confirmations',
  { ...base(), purchaseOrderId: uuid().notNull(), deliveryDate: date().notNull(), note: text() },
  (t) => indexes(t),
);

export const landedCosts = commerce.table(
  'landed_costs',
  { ...base(), purchaseOrderId: uuid().notNull(), kind: text().$type<'freight' | 'insurance' | 'duty' | 'clearing' | 'other'>().notNull(), amount: money().notNull(), basis: text().$type<'value' | 'quantity'>().notNull().default('value') },
  (t) => indexes(t),
);

export const supplierReturns = commerce.table(
  'supplier_returns',
  { ...base(), purchaseOrderId: uuid().notNull(), supplierId: uuid().notNull(), variantId: uuid().notNull(), qty: integer().notNull(), amount: money().notNull(), reason: text().notNull(), creditNote: text() },
  (t) => indexes(t),
);
