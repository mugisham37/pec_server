/** Rent expected in each of the next `months`: every lease counts while its term covers the month's first day. */
export function rentRoll(leases: { monthly: number; start: string; end: string }[], from: string, months = 12) {
  const [year, month] = from.split('-').map(Number) as [number, number];
  return Array.from({ length: months }, (_, i) => {
    const first = new Date(Date.UTC(year, month - 1 + i, 1)).toISOString().slice(0, 10);
    const last = new Date(Date.UTC(year, month + i, 0)).toISOString().slice(0, 10);
    const active = leases.filter((l) => l.start <= last && l.end >= first);
    return { period: first.slice(0, 7), expected: active.reduce((s, l) => s + l.monthly, 0), leases: active.length };
  });
}

/** Tickets still to sell to cover the budget, at the average price sold so far (else the cheapest on offer). */
export function breakEven(cost: number, revenue: number, sold: number, cheapest: number) {
  const price = sold ? revenue / sold : cheapest;
  const gap = Math.max(0, cost - revenue);
  return { gap, ticketsNeeded: gap === 0 ? 0 : price > 0 ? Math.ceil(gap / price) : null, averagePrice: Math.round(price) };
}

/** The day available stock reaches its reorder point at the recent selling rate; null when nothing sells. */
export function reorderDate(available: number, reorderPoint: number, soldInWindow: number, windowDays: number, today: string) {
  if (available <= reorderPoint) return today;
  if (soldInWindow <= 0) return null;
  const days = Math.floor(((available - reorderPoint) * windowDays) / soldInWindow);
  return new Date(Date.parse(today) + days * 86_400_000).toISOString().slice(0, 10);
}
