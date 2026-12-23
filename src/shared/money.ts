import { z } from 'zod';

/** Whole Rwandan francs. bigint in the database and services; a digit string over the wire. */
export type Money = bigint;

// JSON has no bigint: every response, log line and jsonb value writes money as a string.
(BigInt.prototype as unknown as { toJSON(): string }).toJSON = function (this: bigint) {
  return this.toString();
};

const digits = z.string().regex(/^-?\d{1,15}$/, 'must be whole RWF as a digit string');

export const Money = {
  /** Request input: "1500000" -> 1500000n (negative allowed). */
  schema: digits.transform((s) => BigInt(s)),
  /** Request input that must be > 0. */
  positive: digits.transform((s) => BigInt(s)).refine((v) => v > 0n, 'must be greater than 0'),
  parse: (value: string | number | bigint): Money => BigInt(value),
  serialize: (value: Money): string => value.toString(),
  /** For the number-based domain rules; throws instead of losing precision. */
  toNumber(value: Money): number {
    const n = Number(value);
    if (!Number.isSafeInteger(n)) throw new RangeError(`Amount out of range: ${value}`);
    return n;
  },
};
