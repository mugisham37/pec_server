// Pure shop rules, ported from pec_web/src/data/selectors/ecommerce.ts.
import type { OrderStatus } from '../domain/ecommerce.js';
import { netForGross, orderTotal, orderVat, vatOnNet } from '../domain/rules.js';
import { Money } from '../shared/money.js';

export const RETURN_WINDOW_DAYS = 7;
/** Discounts above this share need a reason and manager approval. */
export const DISCOUNT_LIMIT_PCT = 10n;
export const ORDER_INVOICE_DAYS = 14;
export const RESERVING: OrderStatus[] = ['pending', 'confirmed', 'processing'];
export const LIVE: OrderStatus[] = ['pending', 'confirmed', 'processing', 'dispatched'];
export const PIPELINE: OrderStatus[] = ['pending', 'confirmed', 'processing', 'dispatched', 'delivered'];

export type MoneyLine = { qty: number; unitPrice: bigint; discount: bigint };
export type MoneyOrder = { lines: MoneyLine[]; discount: bigint; deliveryFee: bigint };

export const lineTotal = (l: MoneyLine): bigint => l.unitPrice * BigInt(l.qty) - l.discount;

const asNumbers = (o: MoneyOrder) => ({
  lines: o.lines.map((l) => ({ qty: l.qty, unitPrice: Money.toNumber(l.unitPrice), discount: Money.toNumber(l.discount) })),
  discount: Money.toNumber(o.discount),
  deliveryFee: Money.toNumber(o.deliveryFee),
});
/** VAT-inclusive total: lines − discounts + delivery. */
export const totalOf = (o: MoneyOrder): bigint => BigInt(orderTotal(asNumbers(o)));
export const vatOf = (o: MoneyOrder): bigint => BigInt(orderVat(asNumbers(o)));

export const discountTooBig = (discount: bigint, gross: bigint) => discount * 100n > gross * DISCOUNT_LIMIT_PCT;
/** Any line, or the order-level discount, above the limit. */
export const hasBigDiscount = (o: MoneyOrder) =>
  o.lines.some((l) => discountTooBig(l.discount, l.unitPrice * BigInt(l.qty))) ||
  discountTooBig(o.discount, o.lines.reduce((s, l) => s + lineTotal(l), 0n));

/** Value of `qty` units of an order line, rounded half up. */
export const lineShare = (l: MoneyLine, qty: number): bigint => (lineTotal(l) * BigInt(qty) * 2n + BigInt(l.qty)) / (2n * BigInt(l.qty));

/** Invoice lines that total exactly the order total (VAT-inclusive split). */
export function invoiceSplit(total: bigint) {
  const { net, rounding } = netForGross(Money.toNumber(total));
  return { net: BigInt(net), rounding: BigInt(rounding), vat: BigInt(vatOnNet(net)) };
}

/** Supplier bill for good units: net, 18% VAT on net. */
export function receiptBill(lines: { good: number; unitCost: bigint }[]) {
  const net = lines.reduce((s, l) => s + BigInt(l.good) * l.unitCost, 0n);
  const vat = BigInt(vatOnNet(Money.toNumber(net)));
  return { net, vat, total: net + vat };
}

export const stockState = (available: number, reorderAt: number) => (available <= 0 ? 'out' : available <= reorderAt ? 'low' : 'in-stock');

/** Fill up to max stock, never less than the reorder point. */
export function reorderQty(s: { available: number; incoming: number; lowStockAt: number; maxStock: number | null }) {
  const max = s.maxStock ?? s.lowStockAt * 4;
  return Math.max(s.lowStockAt, max - Math.max(0, s.available) - s.incoming);
}

export type Movable = { status: OrderStatus; paymentStatus: string; paymentMethod: string; riderName: string | null; pickup: boolean };
/** Why an order can't move to a status, or undefined when it can. */
export function moveBlocker(o: Movable, to: OrderStatus): string | undefined {
  if (o.status === to) return undefined;
  if (o.status === 'draft') return 'Place the order first.';
  if (o.status === 'cancelled' || o.status === 'returned' || o.status === 'delivered') return `This order is already ${o.status}.`;
  if (to === 'cancelled') return o.status === 'dispatched' ? "It's already with the rider. Wait for it to come back or deliver it." : undefined;
  const from = PIPELINE.indexOf(o.status);
  const target = PIPELINE.indexOf(to);
  if (target < from) return "Orders can't move back a step.";
  if (to === 'delivered' && o.paymentStatus !== 'paid' && o.paymentMethod !== 'invoice')
    return `Can't move to Delivered: payment not collected${o.paymentMethod === 'cod' ? ' (COD)' : ''}.`;
  if (to === 'dispatched' && !o.riderName && !o.pickup) return 'Assign a rider before dispatching.';
  if (o.status === 'pending' && target > 1 && o.paymentStatus !== 'paid' && o.paymentMethod !== 'cod' && o.paymentMethod !== 'invoice')
    return 'Confirm the payment first.';
  return undefined;
}

/** "14:30" + 45 → "15:15", capped at 23:59. */
export function addMinutes(time: string, minutes: number) {
  const m = Math.min(23 * 60 + 59, Number(time.slice(0, 2)) * 60 + Number(time.slice(3, 5)) + minutes);
  return `${String(Math.floor(m / 60)).padStart(2, '0')}:${String(m % 60).padStart(2, '0')}`;
}

/** +250 7XX XXX XXX, or null. */
export function normalizeRwPhone(input: string): string | null {
  const m = /^(?:\+?250|0)?(7[2389]\d{7})$/.exec(input.replace(/[\s-]/g, ''));
  return m ? `+250 ${m[1].slice(0, 3)} ${m[1].slice(3, 6)} ${m[1].slice(6)}` : null;
}

export const slugify = (name: string) =>
  name
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'item';
