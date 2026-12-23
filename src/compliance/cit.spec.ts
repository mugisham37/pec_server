import { citProvision } from './cit.rules.js';

it('charges 30% of profit, nothing on a loss, net of prepayments', () => {
  expect(citProvision(10_000_000n, 4_000_000n, 3000, 500_000n)).toEqual({ profit: 6_000_000n, charge: 1_800_000n, prepaid: 500_000n, balance: 1_300_000n });
  expect(citProvision(1n, 2n, 3000, 0n).charge).toBe(0n);
});
