import { describe, expect, it } from 'vitest';
import { percent, stockCoverDays } from './kpi.rules.js';

describe('KPI calculations', () => {
  it('stock cover is on hand over the daily selling rate', () => {
    expect(stockCoverDays(100, 60)).toBe(50);
    expect(stockCoverDays(100, 0)).toBeNull();
  });

  it('rates survive an empty denominator', () => {
    expect(percent(2, 3)).toBe(66.7);
    expect(percent(5, 0)).toBe(0);
  });
});
