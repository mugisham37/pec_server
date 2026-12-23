// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
import { z } from "zod";
import { Base, Contact, Id, IsoDate, IsoDateTime, Money, PaymentMethod, Ref, Tin } from "./common.js";

export const Supplier = Base.extend({
  slug: z.string(),
  name: z.string(),
  contact: Contact,
  tin: Tin,
  paymentTermsDays: z.number().int().nonnegative(),
  leadTimeDays: z.number().int().nonnegative().optional(),
});
export type Supplier = z.infer<typeof Supplier>;

export const ProductCategory = z.enum(["electronics", "home-kitchen", "beauty", "fashion", "groceries"]);
export const Product = Base.extend({
  name: z.string(),
  slug: z.string(),
  sku: z.string().regex(/^[A-Z0-9-]+$/),
  category: ProductCategory,
  supplierId: Id,
  /** Unit cost, VAT-exclusive. */
  cost: Money.positive(),
  /** Shelf price, VAT-inclusive. */
  price: Money.positive(),
  image: z.string(),
  /** Reorder point. */
  lowStockAt: z.number().int().nonnegative(),
  /** Target level a reorder fills up to. */
  maxStock: z.number().int().positive().optional(),
  barcode: z.string().optional(),
  /** Price waiting for approval (staff edits). */
  pendingPrice: Money.positive().optional(),
  status: z.enum(["active", "archived"]),
});
export type Product = z.infer<typeof Product>;

/** Stock on hand is derived from stock movements. */
export const Variant = z.object({
  id: Id,
  productId: Id,
  sku: z.string(),
  options: z.record(z.string(), z.string()),
  /** Overrides product price when set (VAT-inclusive). */
  price: Money.positive().optional(),
});
export type Variant = z.infer<typeof Variant>;

export const StockMovement = z.object({
  id: Id,
  variantId: Id,
  qty: z.number().int(),
  reason: z.enum(["opening", "sale", "receive", "adjust", "return", "write-off", "cancel", "transfer"]),
  at: IsoDateTime,
  source: z.object({ type: z.enum(["order", "purchase-order", "return", "adjustment"]), id: Id }).optional(),
  byId: Id.optional(),
  note: z.string().optional(),
});
export type StockMovement = z.infer<typeof StockMovement>;

export const Customer = Base.extend({
  slug: z.string(),
  name: z.string(),
  kind: z.enum(["person", "company"]),
  contact: Contact,
  tin: Tin.optional(),
  address: z.string(),
  prefers: PaymentMethod.optional(),
});
export type Customer = z.infer<typeof Customer>;

export const OrderLine = z.object({
  id: Id,
  variantId: Id,
  qty: z.number().int().positive(),
  /** VAT-inclusive unit price at the time of sale. */
  unitPrice: Money.positive(),
  discount: Money.nonnegative(),
});
export type OrderLine = z.infer<typeof OrderLine>;

export const OrderStatus = z.enum(["draft", "pending", "confirmed", "processing", "dispatched", "delivered", "cancelled", "returned"]);
export type OrderStatus = z.infer<typeof OrderStatus>;
export const Order = Base.extend({
  ref: Ref,
  customerId: Id,
  /** Empty only while a draft. */
  lines: z.array(OrderLine),
  deliveryFee: Money.nonnegative(),
  discount: Money.nonnegative(),
  status: OrderStatus,
  paymentStatus: z.enum(["unpaid", "paid", "refunded", "partially-refunded"]),
  paymentMethod: PaymentMethod.or(z.enum(["cod", "invoice"])),
  channel: z.enum(["web", "whatsapp", "instagram", "walk-in", "phone"]),
  deliveryArea: z.string(),
  riderName: z.string().optional(),
  placedAt: IsoDateTime,
  paidAt: IsoDateTime.optional(),
  deliveredAt: IsoDateTime.optional(),
  transactionId: Id.optional(),
  /** Finance invoice raised when the order is paid "by invoice" (AR, aging). */
  invoiceId: Id.optional(),
  /** Stock held for the order (absent = true). Unreserved pending orders move stock on confirm. */
  reserved: z.boolean().optional(),
  confirmedAt: IsoDateTime.optional(),
  packedAt: IsoDateTime.optional(),
  dispatchedAt: IsoDateTime.optional(),
  /** Delivery ETA "HH:MM" today; `wasEta` keeps the promise when it slips. */
  eta: z.string().optional(),
  wasEta: z.string().optional(),
  delayNote: z.string().optional(),
  pickup: z.boolean().optional(),
  address: z.string().optional(),
  slot: z.string().optional(),
  note: z.string().optional(),
  riderNote: z.string().optional(),
  paymentRef: z.string().optional(),
  payerPhone: z.string().optional(),
  discountReason: z.string().optional(),
  smsConfirm: z.boolean().optional(),
});
export type Order = z.infer<typeof Order>;

export const Return = Base.extend({
  ref: Ref,
  orderId: Id,
  lines: z.array(z.object({
    orderLineId: Id,
    qty: z.number().int().positive(),
    condition: z.enum(["like-new", "opened", "damaged"]).optional(),
    action: z.enum(["restock", "write-off"]).optional(),
    refund: Money.nonnegative().optional(),
  })).min(1),
  reason: z.enum(["damaged", "wrong-item", "changed-mind", "late-delivery", "defective"]),
  status: z.enum(["requested", "approved", "received", "awaiting-approval", "refunded", "rejected"]),
  refundAmount: Money.nonnegative(),
  /** Legacy summary flag: any line restocked. */
  restock: z.boolean(),
  requestedAt: IsoDateTime,
  refundedAt: IsoDateTime.optional(),
  /** The customer's own words. */
  note: z.string().optional(),
  approvedAt: IsoDateTime.optional(),
  receivedAt: IsoDateTime.optional(),
  receivedBy: z.string().optional(),
  refundType: z.enum(["full", "partial", "store-credit"]).optional(),
  refundMethod: PaymentMethod.optional(),
  refundTo: z.string().optional(),
  refundDelivery: z.boolean().optional(),
  rejectReason: z.string().optional(),
});
export type Return = z.infer<typeof Return>;

export const PurchaseOrder = Base.extend({
  ref: Ref,
  supplierId: Id,
  /** unitCost is VAT-exclusive. receivedQty counts good units put into stock; damagedQty arrived broken. */
  lines: z.array(z.object({ variantId: Id, qty: z.number().int().positive(), unitCost: Money.positive(), receivedQty: z.number().int().nonnegative(), damagedQty: z.number().int().nonnegative().optional() })).min(1),
  status: z.enum(["draft", "pending-approval", "sent", "partially-received", "received", "cancelled"]),
  orderedAt: IsoDate,
  expectedAt: IsoDate,
  receivedAt: IsoDate.optional(),
  /** First bill; later partial receipts add more bills (source = this PO). */
  billId: Id.optional(),
  approvedAt: IsoDateTime.optional(),
  approvedById: Id.optional(),
  sentAt: IsoDateTime.optional(),
  cancelledAt: IsoDateTime.optional(),
  /** false = short units were cancelled on receipt. */
  backOrder: z.boolean().optional(),
});
export type PurchaseOrder = z.infer<typeof PurchaseOrder>;

/** A manual stock change; write-offs above the threshold wait for approval before moving stock. */
export const StockAdjustment = Base.extend({
  ref: Ref,
  variantId: Id,
  mode: z.enum(["remove", "add", "set"]),
  /** Signed change to on-hand. */
  delta: z.number().int(),
  reason: z.enum(["damaged", "lost", "expired", "returned-to-supplier", "found", "customer-return", "count", "other"]),
  note: z.string().optional(),
  /** Loss at cost for removals (positive). */
  cost: Money.nonnegative(),
  status: z.enum(["posted", "pending-approval", "rejected", "reversed"]),
  hasPhoto: z.boolean().optional(),
});
export type StockAdjustment = z.infer<typeof StockAdjustment>;
