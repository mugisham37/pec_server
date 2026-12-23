/** Pure rules (unit-tested in rules.spec.ts). */
export const POINT_PER_RWF = 100n;
/** One point is worth one franc when redeemed. */
export const pointsFor = (total: bigint) => Number(total / POINT_PER_RWF);

/** Splits `amount` over weights; the last line takes the rounding. */
export function allocate(amount: bigint, weights: bigint[]): bigint[] {
  const total = weights.reduce((a, b) => a + b, 0n);
  if (total <= 0n) return weights.map((_, i) => (i ? 0n : amount));
  let used = 0n;
  return weights.map((w, i) => {
    const share = i === weights.length - 1 ? amount - used : (amount * w) / total;
    used += share;
    return share;
  });
}

/** New weighted-average unit cost after adding `value` to `onHand` units. */
export const loadedCost = (avg: bigint, onHand: number, value: bigint) => (onHand > 0 ? avg + (value + BigInt(onHand) / 2n) / BigInt(onHand) : avg);

/** Supplier invoice against the order and what was received. 1 RWF of rounding is fine. */
export function matchInvoice(net: bigint, received: bigint): 'matched' | 'exception' {
  const gap = net > received ? net - received : received - net;
  return received > 0n && gap <= 1n ? 'matched' : 'exception';
}

/** Option matrix: {Size: [S, M], Colour: [Red]} → every combination. */
export function matrix(options: Record<string, string[]>): Record<string, string>[] {
  return Object.entries(options).reduce<Record<string, string>[]>((rows, [name, values]) => rows.flatMap((r) => values.map((v) => ({ ...r, [name]: v }))), [{}]);
}
