import { describe, expect, it } from 'vitest';
import { breakEven, reorderDate, rentRoll } from './forecast.rules.js';

describe('forecasts', () => {
  it('drops a lease from the month after it ends', () => {
    const roll = rentRoll([{ monthly: 100, start: '2026-01-01', end: '2027-01-31' }], '2027-01-15', 2);
    expect(roll.map((m) => m.expected)).toEqual([100, 0]);
  });
  it('counts the tickets still needed to break even', () => {
    expect(breakEven(1000, 400, 4, 500)).toEqual({ gap: 600, ticketsNeeded: 6, averagePrice: 100 });
    expect(breakEven(100, 400, 4, 500).ticketsNeeded).toBe(0);
    expect(breakEven(100, 0, 0, 0).ticketsNeeded).toBeNull();
  });
  it('dates the reorder', () => {
    expect(reorderDate(40, 10, 30, 30, '2026-12-01')).toBe('2026-12-31');
    expect(reorderDate(5, 10, 0, 30, '2026-12-01')).toBe('2026-12-01');
    expect(reorderDate(40, 10, 0, 30, '2026-12-01')).toBeNull();
  });
});
