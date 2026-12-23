/** Pure rules of the event operations: dynamic prices, deal settlements, agent sales, occupancy, NPS. */

export type Tier = { price: bigint; from?: string; afterSold?: number; minQty?: number };

/** The cheapest reading is not the point: the tier with the most specific condition that holds wins. */
export function tierPrice(base: bigint, tiers: Tier[], at: { today: string; sold: number; qty: number }): bigint {
  // Date and sold-count steps move the price; group tiers then apply on top of whichever step is current.
  const holds = (t: Tier) => (!t.from || at.today >= t.from) && (t.afterSold === undefined || at.sold >= t.afterSold);
  const steps = tiers.filter((t) => !t.minQty && holds(t)).sort((a, b) => (a.afterSold ?? 0) - (b.afterSold ?? 0) || (a.from ?? '').localeCompare(b.from ?? ''));
  const current = steps.at(-1)?.price ?? base;
  const group = tiers.filter((t) => t.minQty && at.qty >= t.minQty && holds(t)).sort((a, b) => b.minQty! - a.minQty!)[0];
  return group && group.price < current ? group.price : current;
}

export type Deal = { basis: 'revenue' | 'profit'; shareBps: number; flat: bigint };

/** What a co-promoter is owed. A losing profit split pays only the flat fee. */
export function settlement(deal: Deal, money: { tickets: bigint; other: bigint; costs: bigint }) {
  const gross = money.tickets + money.other;
  const base = deal.basis === 'revenue' ? gross : gross - money.costs;
  const share = base > 0n ? (base * BigInt(deal.shareBps)) / 10_000n : 0n;
  return { ...money, gross, base, share, flat: deal.flat, total: share + deal.flat };
}

/** Rwanda withholding on artist and service fees. */
export const WHT_BPS = 1500n;
export function withholding(gross: bigint) {
  const wht = (gross * WHT_BPS) / 10_000n;
  return { gross, wht, net: gross - wht };
}

/** An agent keeps the commission, so only the rest is taken from the float. */
export function agentSale(price: bigint, commissionBps: number) {
  const commission = (price * BigInt(commissionBps)) / 10_000n;
  return { commission, fromFloat: price - commission };
}

/** Net promoter score, -100 to 100. */
export function nps(scores: number[]) {
  if (!scores.length) return null;
  const promoters = scores.filter((s) => s >= 9).length;
  const detractors = scores.filter((s) => s <= 6).length;
  return Math.round(((promoters - detractors) / scores.length) * 100);
}

/** Tickets still needed, at the current average price, to cover the costs not met by other income. */
export function breakEven(costs: bigint, otherIncome: bigint, revenue: bigint, sold: number, fallbackPrice: bigint) {
  const gap = costs - otherIncome - revenue;
  const price = sold ? revenue / BigInt(sold) : fallbackPrice;
  if (gap <= 0n) return 0;
  return price > 0n ? Number((gap + price - 1n) / price) : null;
}

export type Named = { name: string; phone?: string; email?: string };

/** A pasted or uploaded CSV of `name, phone, email`; a "name" header line is skipped. */
export function parseNames(csv: string): Named[] {
  return csv
    .split(/\r?\n/)
    .map((line) => [...line.matchAll(/("(?:[^"]|"")*"|[^,;]*)(?:[,;]|$)/g)].map((m) => m[1]!.trim().replace(/^"(.*)"$/, '$1').replaceAll('""', '"').trim()))
    .filter(([name], i) => name && !(i === 0 && /^(full ?)?name$/i.test(name)))
    .map(([name, phone, email]) => ({ name: name!.slice(0, 120), phone: phone || undefined, email: email?.includes('@') ? email : undefined }));
}
