import { splitVat } from '../events/events.rules.js';

export type SellableType = 'variant' | 'ticket-type';
export type PriceLine = { type: SellableType; id: string; qty: number; unitPrice: bigint; productId?: string; category?: string; eventId?: string };

export type PriceList = { id: string; active: boolean; startsAt: Date | null; endsAt: Date | null; priority: number; partyIds: string[]; items: { type: SellableType; sellableId: string; price: bigint; minQty: number }[] };

export type Promotion = {
  id: string;
  name: string;
  code: string | null;
  kind: 'percent' | 'amount' | 'bxgy' | 'bundle' | 'free-delivery';
  value: bigint;
  buyQty: number | null;
  getQty: number | null;
  scope: { productIds?: string[]; categories?: string[]; eventIds?: string[]; ticketTypeIds?: string[] };
  minSpend: bigint | null;
  limitPerParty: number | null;
  limitTotal: number | null;
  startsAt: Date | null;
  endsAt: Date | null;
  active: boolean;
  /** Redemptions so far (reserved or redeemed). */
  used: number;
  usedByBuyer: number;
};

const inWindow = (x: { active: boolean; startsAt: Date | null; endsAt: Date | null }, now: Date) => x.active && (!x.startsAt || x.startsAt <= now) && (!x.endsAt || x.endsAt > now);

/** The highest-priority running list that prices this item for this buyer; else the shelf price. */
export function unitPrice(base: bigint, item: { type: SellableType; id: string; qty: number }, lists: PriceList[], now: Date, partyId?: string): bigint {
  for (const list of [...lists].sort((a, b) => b.priority - a.priority)) {
    if (!inWindow(list, now) || (list.partyIds.length && !(partyId && list.partyIds.includes(partyId)))) continue;
    const tier = list.items.filter((i) => i.type === item.type && i.sellableId === item.id && i.minQty <= item.qty).sort((a, b) => b.minQty - a.minQty)[0];
    if (tier) return tier.price;
  }
  return base;
}

function inScope(scope: Promotion['scope'], l: PriceLine) {
  const lists = [scope.productIds, scope.categories, scope.eventIds, scope.ticketTypeIds];
  if (lists.every((x) => !x?.length)) return true;
  return !!(scope.productIds?.includes(l.productId!) || scope.categories?.includes(l.category!) || scope.eventIds?.includes(l.eventId!) || (l.type === 'ticket-type' && scope.ticketTypeIds?.includes(l.id)));
}

const sum = (lines: PriceLine[]) => lines.reduce((s, l) => s + l.unitPrice * BigInt(l.qty), 0n);

/** What a promotion takes off, or why it doesn't apply. */
export function promotionValue(p: Promotion, lines: PriceLine[], deliveryFee: bigint, now: Date): bigint | string {
  if (!inWindow(p, now)) return 'This promotion is not running.';
  if (p.limitTotal !== null && p.used >= p.limitTotal) return 'This promotion is used up.';
  if (p.limitPerParty !== null && p.usedByBuyer >= p.limitPerParty) return 'You have already used this promotion.';
  const subtotal = sum(lines);
  if (p.minSpend !== null && subtotal < p.minSpend) return `Spend at least ${p.minSpend} RWF to use this.`;
  const hit = lines.filter((l) => inScope(p.scope, l));
  if (!hit.length) return "This promotion doesn't cover anything in your cart.";
  const none = 'Your cart does not qualify yet.';
  switch (p.kind) {
    case 'percent':
      return (sum(hit) * p.value) / 100n;
    case 'amount':
      return p.value < sum(hit) ? p.value : sum(hit);
    case 'free-delivery':
      return deliveryFee || none;
    case 'bxgy': {
      // Cheapest units are the free ones.
      const units = hit.flatMap((l) => Array.from({ length: l.qty }, () => l.unitPrice)).sort((a, b) => (a < b ? -1 : a > b ? 1 : 0));
      const size = (p.buyQty ?? 0) + (p.getQty ?? 0);
      if (!size || !p.getQty) return none;
      const free = Math.floor(units.length / size) * p.getQty;
      return units.slice(0, free).reduce((s, x) => s + x, 0n) || none;
    }
    case 'bundle': {
      const parts = (p.scope.productIds ?? []).map((id) => hit.filter((l) => l.productId === id));
      if (parts.length < 2 || parts.some((x) => !x.length)) return none;
      const sets = Math.min(...parts.map((x) => x.reduce((s, l) => s + l.qty, 0)));
      const normal = parts.reduce((s, x) => s + x.reduce((m, l) => (l.unitPrice < m ? l.unitPrice : m), x[0].unitPrice), 0n);
      return normal > p.value ? (normal - p.value) * BigInt(sets) : none;
    }
  }
}

/**
 * Prices are VAT-inclusive. Automatic promotions apply when they qualify; an entered code must
 * qualify or `error` says why.
 */
export function priceCart(lines: PriceLine[], promotions: Promotion[], opts: { now: Date; deliveryFee: bigint; code?: string }) {
  const subtotal = sum(lines);
  const applied: { id: string; name: string; code: string | null; amount: bigint }[] = [];
  let goods = 0n;
  let delivery = opts.deliveryFee;
  let error: string | undefined;
  const code = opts.code?.trim().toUpperCase();
  if (code && !promotions.some((p) => p.code?.toUpperCase() === code)) error = 'Unknown code.';
  for (const p of promotions) {
    if (p.code && p.code.toUpperCase() !== code) continue;
    const value = promotionValue(p, lines, delivery, opts.now);
    if (typeof value === 'string') {
      if (p.code) error = value;
      continue;
    }
    const amount = p.kind === 'free-delivery' ? value : value > subtotal - goods ? subtotal - goods : value;
    if (amount <= 0n) continue;
    if (p.kind === 'free-delivery') delivery -= amount;
    else goods += amount;
    applied.push({ id: p.id, name: p.name, code: p.code, amount });
  }
  const total = subtotal - goods + delivery;
  const { net, vat } = splitVat(total);
  return { subtotal, discount: goods, deliveryFee: delivery, total, net, vat, promotions: applied, error };
}

/** Spreads an order discount over lines in proportion, to the franc. */
export function spread(totals: bigint[], discount: bigint): bigint[] {
  const all = totals.reduce((s, x) => s + x, 0n);
  if (!all) return totals;
  let left = discount;
  const out = totals.map((t) => {
    const cut = (discount * t) / all;
    left -= cut;
    return t - cut;
  });
  for (let i = 0; left > 0n && i < out.length; i++) {
    const cut = left < out[i] ? left : out[i];
    out[i] -= cut;
    left -= cut;
  }
  return out;
}
