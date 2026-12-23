import { payrollTotals, TAX_RATES_2026 } from '../domain/payroll.js';
import { payrollJournal } from './payroll.rules.js';

describe('payroll journal', () => {
  it('balances and splits PAYE, both RSSB shares and net pay', () => {
    const pay = [
      { basic: 1_200_000, allowances: 0, departmentId: 'events' },
      { basic: 333_333, allowances: 7, departmentId: 'finance' },
    ];
    const totals = payrollTotals(pay, TAX_RATES_2026);
    const lines = payrollJournal(pay.map((p) => ({ gross: p.basic + p.allowances, departmentId: p.departmentId })), totals, ['events', 'finance']);
    const sum = (side: 'debit' | 'credit') => lines.reduce((s, l) => s + ((l as Record<string, unknown>)[side] as bigint | undefined ?? 0n), 0n);
    expect(sum('debit')).toBe(sum('credit'));
    expect(lines.find((l) => l.account === '2700')).toMatchObject({ credit: BigInt(totals.net) });
    expect(lines.find((l) => l.account === '2400')).toMatchObject({ credit: BigInt(totals.rssbTotal) });
    expect(totals.gross).toBe(totals.net + totals.paye + totals.rssbEmployee);
  });
});
