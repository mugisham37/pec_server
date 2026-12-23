import { z } from 'zod';
import { ProductCategory, Return, StockAdjustment } from '../domain/ecommerce.js';
import { PaymentMethod } from '../domain/common.js';
import { Money } from '../shared/money.js';
import { pageQuerySchema } from '../shared/pagination.js';

export const id = z.uuid();
export const refParam = z.string().trim().min(2).max(60);
const text = (max = 200) => z.string().trim().max(max);
const day = z.iso.date();
const qty = z.number().int().min(1).max(1_000_000);
const count = z.number().int().min(0).max(1_000_000);
const price = Money.positive;
const amount = Money.schema.refine((v) => v >= 0n, 'must not be negative');
export const reasonBody = z.object({ reason: text(500).min(1, 'Add the reason.') });
export const noteBody = z.object({ note: text(200) });

/** `a,b` list filters, as the front end keeps them in the URL. */
const csv = z
  .string()
  .max(500)
  .optional()
  .transform((v) => v?.split(',').filter(Boolean));
const category = z.union([ProductCategory, z.literal('archived')]).optional();

/* catalogue */
export const productsQuery = pageQuerySchema.extend({
  category,
  status: z.enum(['active', 'archived']).optional(),
  stock: csv,
  supplier: csv,
  supplierId: id.optional(),
  q: text(100).optional(),
});
const variantInput = z.object({ options: z.record(text(40), text(60)), price: price.optional(), openingStock: count.default(0) });
const productFields = {
  name: text(120).min(2, 'Enter the product name.'),
  category: ProductCategory,
  price,
  cost: price,
  supplierId: id,
  lowStockAt: count,
  maxStock: qty.optional(),
  barcode: text(40).optional(),
  allowNegativeStock: z.boolean().optional(),
};
export const createProductBody = z.object({ ...productFields, openingStock: count.default(0), variants: z.array(variantInput).max(50).optional() });
export const updateProductBody = z.object(productFields).partial();
export const archiveBody = z.object({ archived: z.boolean() });

/* inventory */
/** `category` and `supplier` are comma-separated. `tab` is the screen's view: active products only, with tab counts. */
export const inventoryQuery = pageQuerySchema.extend({ state: z.enum(['low', 'out']).optional(), tab: z.enum(['all', 'low', 'out', 'overstock']).optional(), category: text(500).optional(), supplier: text(2000).optional(), q: text(100).optional() });
export const adjustBody = z.object({
  variantId: id,
  mode: StockAdjustment.shape.mode,
  qty: count,
  reason: StockAdjustment.shape.reason,
  note: text(500).optional(),
  hasPhoto: z.boolean().optional(),
  expectedAvailable: z.number().int().optional(),
});

/* parties */
export const customersQuery = pageQuerySchema.extend({ q: text(100).optional(), kind: z.enum(['person', 'company']).optional() });
export const createCustomerBody = z.object({
  name: text(120).min(2, "Enter the customer's name."),
  phone: text(20).optional(),
  email: z.email().max(254).optional(),
  area: text(80).optional(),
  tin: text(20).optional(),
  prefers: PaymentMethod.optional(),
});
export const createSupplierBody = z.object({
  name: text(120).min(2),
  tin: z.string().regex(/^\d{9}$/, 'A TIN has 9 digits.'),
  phone: text(20).optional(),
  email: z.email().max(254).optional(),
  paymentTermsDays: z.number().int().min(0).max(365),
  leadTimeDays: z.number().int().min(0).max(365).optional(),
});

export const suppliersQuery = pageQuerySchema.extend({ q: text(100).optional() });

/* orders */
export const ordersQuery = pageQuerySchema.extend({
  status: z.enum(['pending', 'confirmed', 'processing', 'dispatched', 'delivered', 'cancelled', 'returned']).optional(),
  paymentStatus: z.enum(['unpaid', 'paid', 'refunded', 'partially-refunded']).optional(),
  channel: z.enum(['web', 'whatsapp', 'instagram', 'walk-in', 'phone']).optional(),
  from: day.optional(),
  to: day.optional(),
  riderName: text(80).optional(),
  q: text(100).optional(),
  payment: csv,
  area: csv,
  rider: csv,
  /** Only the live board: open orders and today's deliveries. */
  board: z.enum(['true', 'false']).optional(),
});
export const draftBody = z
  .object({
    customerId: id.nullable(),
    lines: z.array(z.object({ variantId: id, qty, discount: amount.optional() })).max(100),
    deliveryFee: amount,
    discount: amount,
    pickup: z.boolean(),
    deliveryArea: text(80),
    address: text(200),
    slot: text(40),
    riderName: text(80),
    riderNote: text(200),
    reserved: z.boolean(),
    smsConfirm: z.boolean(),
    discountReason: text(200),
    paymentMethod: z.enum(['momo', 'airtel', 'bank', 'card', 'cash', 'cod', 'invoice']),
    note: text(200),
    channel: z.enum(['web', 'whatsapp', 'instagram', 'walk-in', 'phone']),
  })
  .partial();
const collected = { method: PaymentMethod, accountId: id.optional(), reference: text(80).default(''), payerPhone: text(20).optional() };
export const placeBody = z.object({
  mode: z.enum(['pay-now', 'cod', 'invoice', 'pending']),
  payment: z.object(collected).optional(),
});
export const statusBody = z.object({ status: z.enum(['pending', 'confirmed', 'processing', 'dispatched', 'delivered', 'cancelled']) });
export const paymentBody = z.object({ ...collected, amount: price });
export const riderBody = z.object({
  riderName: text(80).min(1, 'Choose a rider.'),
  eta: z
    .string()
    .regex(/^\d{2}:\d{2}$/, 'Enter the ETA as HH:MM.')
    .optional(),
});
export const delayBody = z.object({ minutes: z.number().int().min(5, 'Enter the delay in minutes (5 or more).').max(1440), note: text(200).default('') });
export const phoneBody = z.object({ phone: text(20) });

/* returns */
export const returnsQuery = pageQuerySchema.extend({ status: z.union([Return.shape.status, z.literal('review')]).optional(), q: text(100).optional() });
export const createReturnBody = z.object({
  orderRef: refParam,
  lines: z.array(z.object({ orderLineId: id, qty: count })).min(1).max(100),
  reason: Return.shape.reason,
  note: text(500).optional(),
});
export const receiveReturnBody = z.object({ receivedBy: text(80).default('') });
export const inspectBody = z.object({
  lines: z
    .array(z.object({ orderLineId: id, condition: z.enum(['like-new', 'opened', 'damaged']), action: z.enum(['restock', 'write-off']), refund: amount }))
    .min(1)
    .max(100),
  refundType: z.enum(['full', 'partial', 'store-credit']),
  amount,
  method: PaymentMethod.optional(),
  to: text(80).optional(),
  accountId: id.optional(),
  refundDelivery: z.boolean(),
  reason: text(500).optional(),
});

/* purchasing */
export const purchasesQuery = pageQuerySchema.extend({
  status: z.enum(['draft', 'pending-approval', 'sent', 'partially-received', 'received', 'cancelled']).optional(),
  supplierId: id.optional(),
  supplier: csv,
  q: text(100).optional(),
});
export const createPoBody = z.object({
  supplierId: id,
  lines: z.array(z.object({ variantId: id, qty, unitCost: price })).min(1, 'Add at least one product.').max(100),
  expectedAt: day.optional(),
  submit: z.boolean().default(true),
});
export const receivePoBody = z.object({
  lines: z
    .array(
      z.object({
        variantId: id,
        arrived: count,
        damaged: count,
        batch: z.object({ code: text(60).min(1), expiresOn: z.iso.date().optional() }).optional(),
        serials: z.array(text(80).min(1)).max(1000).optional(),
      }),
    )
    .min(1)
    .max(100),
  locationId: id.optional(),
  backOrder: z.boolean(),
  supplierInvoiceNo: text(60).min(1, 'Enter the supplier invoice number to create the bill.'),
  note: text(500).optional(),
});
export const problemBody = z.object({ message: text(1000).min(5, 'Describe the problem for the supplier.') });

export const periodQuery = z.object({ from: day, to: day }).refine((v) => v.to >= v.from, { message: 'End date must be after start', path: ['to'] });
