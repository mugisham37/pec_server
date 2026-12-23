import { describe, expect, it } from 'vitest';
import { receiptsView, reconcileView, requisitionErrors, validateReceipt, vatInside } from './rules.js';

const items = [{ description: 'Speakers', qty: 2, unitPrice: 50_000n }];
const receipt = (over: object = {}) => ({ id: 'r1', amount: 90_000n, date: '2026-12-02', line: 0, status: 'submitted', ebmNumber: 'SDC-0001-000001', ...over });

describe('requisition rules', () => {
  it('rejects a ledger code outside the expense categories', () => {
    const e = requisitionErrors({ title: 'x', category: '1001', neededBy: '2026-12-30', purpose: 'a purpose long enough to pass', items, payee: { name: 'A' }, attachments: [] }, 0, null, '2026-12-22');
    expect(Object.keys(e)).toEqual(['category']);
  });
  it('flags over-line totals and duplicate EBM numbers, warns on VAT', () => {
    const issues = validateReceipt({ total: 105_001n, date: '2026-12-02', ebm: 'SDC-0001-000001', vat: 1n }, { lineAmount: 100_000n, paidAt: '2026-12-01', today: '2026-12-22', usedEbm: ['SDC-0001-000001'] });
    expect(issues.map((i) => [i.field, i.blocking])).toEqual([['total', true], ['ebm', true], ['vat', false]]);
    expect(vatInside(118_000n)).toBe(18_000n);
  });
  it('counts returned cash towards coverage', () => {
    expect(receiptsView(items, [receipt()], 10_000n).coverage.canSend).toBe(true);
    expect(receiptsView(items, [receipt()], 0n).coverage.remaining).toBe(10_000n);
  });
  it('blocks completion until unspent cash is back, or the overspend is topped up', () => {
    const open = reconcileView(items, [receipt()], null, '2026-12-01');
    expect(open.unspent).toBe(10_000n);
    expect(open.blockers).toHaveLength(1);
    const over = reconcileView(items, [receipt({ amount: 101_000n })], { actuals: [null], accepted: [], topUp: { amount: '1000', accountId: 'a', reference: 'ref1', date: '2026-12-02' } }, '2026-12-01');
    expect(over.blockers).toEqual([]);
  });
});
