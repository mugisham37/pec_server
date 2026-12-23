/** Whole RWF, half-up; a loss carries no charge. `balance` below zero means prepayments exceed the charge. */
export function citProvision(income: bigint, expense: bigint, rateBps: number, prepaid: bigint) {
  const profit = income - expense;
  const charge = profit > 0n ? (profit * BigInt(rateBps) + 5_000n) / 10_000n : 0n;
  return { profit, charge, prepaid, balance: charge - prepaid };
}
