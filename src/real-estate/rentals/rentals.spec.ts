import { escalated, poolShare } from './billing.service.js';
import { rentalTax } from './owners.service.js';
import { noticeDays, settle, stageFor } from './tenancy.service.js';

describe('rental rules', () => {
  it('takes unpaid charges from the deposit first, then damage', () => {
    expect(settle(700n, 200n, 100n)).toEqual({ paidArrears: 200n, kept: 100n, refund: 400n, stillOwed: 0n });
    expect(settle(300n, 400n, 100n)).toEqual({ paidArrears: 300n, kept: 0n, refund: 0n, stillOwed: 200n });
  });
  it('moves collection stages with days late', () => {
    expect([1, 3, 14, 30, 60].map(stageFor)).toEqual([undefined, 'reminder', 'demand', 'final-notice', 'legal']);
  });
  it('knows notice periods', () => {
    expect(noticeDays('vacate', 45)).toBe(45);
    expect(noticeDays('rent-change')).toBe(60);
  });
  it('splits a pool and escalates rent', () => {
    expect(poolShare(90_000n, 'size', 60, 180, 3)).toBe(30_000n);
    expect(poolShare(90_000n, 'equal', 60, 180, 4)).toBe(22_500n);
    expect(escalated(350_000n, { type: 'percent', value: 5 })).toBe(367_500n);
    expect(escalated(350_000n, { type: 'step', value: 20_000 })).toBe(370_000n);
  });
  it('estimates rental income tax', () => {
    expect(rentalTax(360_000n)).toBe(0n);
    expect(rentalTax(2_000_000n)).toBe(164_000n);
    expect(rentalTax(4_000_000n)).toBe(464_000n);
  });
});
