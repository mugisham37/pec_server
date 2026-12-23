import { TAX_RATES_2026 } from '../domain/payroll.js';
import { approvalPresetRules, defaultApprovalRules } from './approval-defaults.js';
import { lastUsed } from './number-formats.service.js';
import { bandsError, numberFormatSchema, taxRateSchema } from './org.schemas.js';
import { ruleProblems } from '../shared/approvals/routing.js';

describe('org', () => {
  it('validates PAYE bands', () => {
    expect(bandsError(TAX_RATES_2026.payeBands)).toBeUndefined();
    expect(bandsError([{ upTo: 60_000 }])).toMatch(/open-ended/);
    expect(bandsError([{ upTo: null }, { upTo: null }])).toMatch(/Only the last/);
    expect(taxRateSchema.safeParse({ effectiveFrom: '2027-02-01', payeBands: [] }).success).toBe(false);
  });

  it('never goes below a number already issued, whichever counter the reset rule uses', () => {
    const counters = [
      { docType: 'bill' as const, year: 2025, last: 90 },
      { docType: 'bill' as const, year: 2026, last: 12 },
    ];
    expect(lastUsed(counters, 'bill', 'yearly', 2026)).toBe(12);
    expect(lastUsed(counters, 'bill', 'never', 2026)).toBe(90);
    expect(numberFormatSchema.safeParse({ prefix: 'B1', sep: '-', year: 'none', pad: 4, reset: 'yearly', next: 1 }).success).toBe(false);
  });

  it('ships publishable rule sets', () => {
    const rules = defaultApprovalRules();
    for (const subject of new Set(rules.map((r) => r.subject))) expect(ruleProblems(rules.filter((r) => r.subject === subject))).toEqual([]);
    for (const preset of ['simple', 'managers'] as const) expect(ruleProblems(approvalPresetRules(preset))).toEqual([]);
  });
});
