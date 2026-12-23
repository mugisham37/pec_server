/** Weighted average cost after receiving `qty` at `unitCost`, rounded to whole RWF. */
export function averageCost(onHand: number, avgCost: bigint, qty: number, unitCost: bigint): bigint {
  if (qty <= 0) return avgCost;
  // Nothing (or a negative balance) on the shelf: the old average describes no stock.
  if (onHand <= 0) return unitCost;
  const total = BigInt(onHand + qty);
  return (BigInt(onHand) * avgCost + BigInt(qty) * unitCost + total / 2n) / total;
}

/** First-expired-first-out: batches without a date go last. Returns what to take from each. */
export function fefo<T extends { qty: number; expiresOn: string | null }>(batches: T[], qty: number): { batch: T; take: number }[] {
  const picks: { batch: T; take: number }[] = [];
  for (const batch of [...batches].sort((a, b) => (a.expiresOn ?? '9999').localeCompare(b.expiresOn ?? '9999'))) {
    if (qty <= 0) break;
    const take = Math.min(qty, batch.qty);
    if (take > 0) picks.push({ batch, take });
    qty -= take;
  }
  return picks;
}
