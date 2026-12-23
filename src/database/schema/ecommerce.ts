import { parties } from './parties.js';
import { boolean, date, integer, jsonb, snakeCase, text, unique, index, uuid } from 'drizzle-orm/pg-core';
import { Customer, Order, OrderStatus, ProductCategory, Product, PurchaseOrder, Return, StockAdjustment, StockMovement } from '../../domain/ecommerce.js';
import { enumOf, base, indexes, money, paymentMethodEnum, ts } from './common.js';
import { bills, invoices, transactions } from './finance.js';
import { users } from './identity.js';
import { locations } from './locations.js';

export const ecommerce = snakeCase.schema('ecommerce');
export const productCategory = enumOf('product_category', ProductCategory.options);
export const productStatus = enumOf('product_status', Product.shape.status.options);
export const stockReason = enumOf('stock_reason', StockMovement.shape.reason.options);
export const customerKind = enumOf('customer_kind', Customer.shape.kind.options);
export const orderStatus = enumOf('order_status', OrderStatus.options);
export const paymentStatus = enumOf('payment_status', Order.shape.paymentStatus.options);
export const orderPaymentMethod = enumOf('order_payment_method', ['momo', 'airtel', 'bank', 'card', 'cash', 'cod', 'invoice']);
export const orderChannel = enumOf('order_channel', Order.shape.channel.options);
export const returnReason = enumOf('return_reason', Return.shape.reason.options);
export const returnStatus = enumOf('return_status', Return.shape.status.options);
export const itemCondition = enumOf('item_condition', ['like-new', 'opened', 'damaged']);
export const returnAction = enumOf('return_action', ['restock', 'write-off']);
export const refundType = enumOf('refund_type', Return.shape.refundType.unwrap().options);
export const poStatus = enumOf('po_status', PurchaseOrder.shape.status.options);
export const adjustMode = enumOf('adjust_mode', StockAdjustment.shape.mode.options);
export const adjustReason = enumOf('adjust_reason', StockAdjustment.shape.reason.options);
export const stockAdjustmentStatus = enumOf('stock_adjustment_status', StockAdjustment.shape.status.options);

export const suppliers = ecommerce.table(
  'suppliers',
  { ...base(), slug: text().notNull(), name: text().notNull(), contact: jsonb().notNull().default({}), tin: text().notNull(), paymentTermsDays: integer().notNull(), leadTimeDays: integer(), partyId: uuid().references(() => parties.id) },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug), unique().on(t.companyId, t.tin)],
);

export const products = ecommerce.table(
  'products',
  {
    ...base(),
    name: text().notNull(),
    slug: text().notNull(),
    sku: text().notNull(),
    category: productCategory().notNull(),
    supplierId: uuid().notNull().references(() => suppliers.id),
    cost: money().notNull(),
    price: money().notNull(),
    image: text().notNull().default(''),
    lowStockAt: integer().notNull().default(0),
    maxStock: integer(),
    barcode: text(),
    description: text().notNull().default(''),
    /** Storage keys or https URLs, in display order. `image` stays the first one. */
    images: jsonb().$type<string[]>().notNull().default([]),
    specs: jsonb().$type<{ name: string; value: string }[]>().notNull().default([]),
    brand: text(),
    /** commerce.shop_categories; the old `category` enum stays for reports. */
    categoryId: uuid(),
    tags: jsonb().$type<string[]>().notNull().default([]),
    unit: text().notNull().default('piece'),
    packSize: integer().notNull().default(1),
    seoTitle: text(),
    seoDescription: text(),
    channels: jsonb().$type<('web' | 'pos' | 'whatsapp')[]>().notNull().default(['web', 'pos', 'whatsapp']),
    pendingPrice: money(),
    status: productStatus().notNull().default('active'),
    allowNegativeStock: boolean().notNull().default(false),
    /** Previous values for the time-limited undo of the last edit. */
    undo: jsonb(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.sku), unique().on(t.companyId, t.slug), unique().on(t.companyId, t.barcode)],
);

export const variants = ecommerce.table(
  'variants',
  { ...base(), productId: uuid().notNull().references(() => products.id), sku: text().notNull(), options: jsonb().notNull().default({}), price: money(), barcode: text() },
  (t) => [...indexes(t), unique().on(t.companyId, t.sku), unique().on(t.companyId, t.barcode)],
);

/** Append-only; stock on hand = sum(qty). */
export const stockMovements = ecommerce.table(
  'stock_movements',
  { ...base(), variantId: uuid().notNull().references(() => variants.id), qty: integer().notNull(), reason: stockReason().notNull(), at: ts().notNull().defaultNow(), sourceType: text(), sourceId: uuid(), byId: uuid().references(() => users.id), note: text(),
    /** Null only on rows written before stock had locations. */
    locationId: uuid().references(() => locations.id), unitCost: money() },
  (t) => [...indexes(t), index().on(t.companyId, t.variantId, t.at), index().on(t.companyId, t.sourceId)],
);

export const stockAdjustments = ecommerce.table(
  'stock_adjustments',
  { ...base(), ref: text().notNull(), variantId: uuid().notNull().references(() => variants.id), mode: adjustMode().notNull(), delta: integer().notNull(), reason: adjustReason().notNull(), note: text(), cost: money().notNull().default(0n), status: stockAdjustmentStatus().notNull(), hasPhoto: boolean().notNull().default(false) },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const customers = ecommerce.table(
  'customers',
  { ...base(), slug: text().notNull(), name: text().notNull(), kind: customerKind().notNull(), email: text(), phoneEnc: text(), phoneBidx: text(), tin: text(), address: text().notNull().default(''), prefers: paymentMethodEnum(), partyId: uuid().references(() => parties.id) },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug), index().on(t.companyId, t.phoneBidx)],
);

export const orders = ecommerce.table(
  'orders',
  {
    ...base(),
    ref: text().notNull(),
    /** Null only while a draft. */
    customerId: uuid().references(() => customers.id),
    deliveryFee: money().notNull().default(0n),
    discount: money().notNull().default(0n),
    status: orderStatus().notNull().default('draft'),
    paymentStatus: paymentStatus().notNull().default('unpaid'),
    paymentMethod: orderPaymentMethod().notNull().default('momo'),
    channel: orderChannel().notNull().default('phone'),
    deliveryArea: text().notNull().default(''),
    riderName: text(),
    placedAt: ts().notNull().defaultNow(),
    paidAt: ts(),
    deliveredAt: ts(),
    transactionId: uuid().references(() => transactions.id),
    invoiceId: uuid().references(() => invoices.id),
    reserved: boolean().notNull().default(true),
    confirmedAt: ts(),
    packedAt: ts(),
    dispatchedAt: ts(),
    eta: text(),
    wasEta: text(),
    delayNote: text(),
    pickup: boolean().notNull().default(false),
    address: text(),
    slot: text(),
    note: text(),
    riderNote: text(),
    paymentRef: text(),
    payerPhone: text(),
    discountReason: text(),
    smsConfirm: boolean().notNull().default(false),
    /** Previous values for the time-limited undo of the last status/rider/delay change. */
    undo: jsonb(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), index().on(t.companyId, t.placedAt), index().on(t.companyId, t.deliveredAt)],
);

export const orderLines = ecommerce.table(
  'order_lines',
  { ...base(), orderId: uuid().notNull().references(() => orders.id, { onDelete: 'cascade' }), variantId: uuid().notNull().references(() => variants.id), qty: integer().notNull(), unitPrice: money().notNull(), discount: money().notNull().default(0n) },
  (t) => indexes(t),
);

export const returns = ecommerce.table(
  'returns',
  {
    ...base(),
    ref: text().notNull(),
    orderId: uuid().notNull().references(() => orders.id),
    reason: returnReason().notNull(),
    status: returnStatus().notNull().default('requested'),
    refundAmount: money().notNull(),
    restock: boolean().notNull().default(false),
    requestedAt: ts().notNull(),
    refundedAt: ts(),
    note: text(),
    approvedAt: ts(),
    receivedAt: ts(),
    receivedBy: text(),
    refundType: refundType(),
    refundMethod: paymentMethodEnum(),
    refundTo: text(),
    refundDelivery: boolean(),
    rejectReason: text(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), index().on(t.companyId, t.requestedAt)],
);

export const returnLines = ecommerce.table(
  'return_lines',
  { ...base(), returnId: uuid().notNull().references(() => returns.id, { onDelete: 'cascade' }), orderLineId: uuid().notNull().references(() => orderLines.id), qty: integer().notNull(), condition: itemCondition(), action: returnAction(), refund: money() },
  (t) => indexes(t),
);

export const purchaseOrders = ecommerce.table(
  'purchase_orders',
  { ...base(), ref: text().notNull(), supplierId: uuid().notNull().references(() => suppliers.id), status: poStatus().notNull().default('draft'), orderedAt: date().notNull(), expectedAt: date().notNull(), receivedAt: date(), billId: uuid().references(() => bills.id), approvedAt: ts(), approvedById: uuid().references(() => users.id), sentAt: ts(), cancelledAt: ts(), backOrder: boolean().notNull().default(true) },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const purchaseOrderLines = ecommerce.table(
  'purchase_order_lines',
  { ...base(), purchaseOrderId: uuid().notNull().references(() => purchaseOrders.id, { onDelete: 'cascade' }), variantId: uuid().notNull().references(() => variants.id), qty: integer().notNull(), unitCost: money().notNull(), receivedQty: integer().notNull().default(0), damagedQty: integer().notNull().default(0) },
  (t) => indexes(t),
);
