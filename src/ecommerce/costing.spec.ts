import { averageCost, fefo } from './costing.js';

describe('averageCost', () => {
  it('weights by quantity and rounds', () => {
    expect(averageCost(10, 100n, 5, 160n)).toBe(120n);
    expect(averageCost(2, 100n, 1, 101n)).toBe(100n);
    expect(averageCost(1, 100n, 1, 101n)).toBe(101n);
  });
  it('takes the new cost on an empty or negative shelf, ignores issues', () => {
    expect(averageCost(0, 999n, 3, 50n)).toBe(50n);
    expect(averageCost(-2, 999n, 3, 50n)).toBe(50n);
    expect(averageCost(4, 70n, -1, 500n)).toBe(70n);
  });
});

describe('fefo', () => {
  it('takes the earliest expiry first and undated last', () => {
    const picks = fefo([{ id: 'n', qty: 5, expiresOn: null }, { id: 'b', qty: 3, expiresOn: '2027-03-01' }, { id: 'a', qty: 2, expiresOn: '2027-01-01' }], 6);
    expect(picks.map((p) => [p.batch.id, p.take])).toEqual([['a', 2], ['b', 3], ['n', 1]]);
  });
});
