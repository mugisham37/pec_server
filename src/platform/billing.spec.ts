import { describe, expect, it } from 'vitest';
import { pastGrace } from './billing.service.js';

describe('company billing', () => {
  it('suspends only after the grace period', () => {
    expect(pastGrace('2027-01-10', 14, '2027-01-24')).toBe(false);
    expect(pastGrace('2027-01-10', 14, '2027-01-25')).toBe(true);
  });
});
