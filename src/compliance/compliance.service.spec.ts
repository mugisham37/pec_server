import { describe, expect, it } from 'vitest';
import { contractMonthly, contractState, signBlocker } from './contract.rules.js';
import { dueDateOf, periodRange, periodsOf, sourceUuid, taxState, textPdf } from './tax.rules.js';

describe('tax calendar', () => {
  it('dates returns the RRA way', () => {
    expect(dueDateOf('2026-12', 15)).toBe('2027-01-15');
    expect(dueDateOf('2026-Q3', 31)).toBe('2026-10-31');
    expect(dueDateOf('2026', 31)).toBe('2027-03-31');
    expect(periodsOf('quarterly', 2026)).toHaveLength(4);
    expect(periodRange('2026-Q4')).toMatchObject({ start: '2026-10-01', end: '2026-12-31' });
    expect(taxState({ status: 'filed', dueDate: '2026-12-01' }, '2026-12-02')).toBe('overdue');
  });
  it('makes a stable uuid and a pdf', () => {
    expect(sourceUuid('a', 'b')).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-5[0-9a-f]{3}-8[0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(textPdf(['(x)']).toString()).toMatch(/^%PDF-1\.4[\s\S]*\\\(x\\\)[\s\S]*%%EOF$/);
  });
});

describe('contracts', () => {
  it('derives state and monthly value', () => {
    expect(contractState({ status: 'active', end: '2027-01-01' }, '2026-12-22')).toBe('expiring');
    expect(contractMonthly({ start: '2026-01-01', end: '2026-12-31', value: 12_000_000n })).toBe(1_000_000n);
  });
  it('blocks signing above the threshold without approval', () => {
    expect(signBlocker(5_000_000n, undefined)).toBeUndefined();
    expect(signBlocker(6_000_000n, undefined)).toBeDefined();
    expect(signBlocker(6_000_000n, { status: 'approved', amount: 6_000_000n })).toBeUndefined();
    expect(signBlocker(7_000_000n, { status: 'approved', amount: 6_000_000n })).toBeDefined();
  });
});
