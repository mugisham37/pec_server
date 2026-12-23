import { billError, billTotal } from './bills/bills.service.js';
import { transferFee } from './accounts/accounts.service.js';
import { setupAccountError } from './accounts/setup-money.service.js';
import { budgetStatus } from './budgets/budgets.service.js';
import { invoiceIssueError } from './invoices/invoices.service.js';
import { autoMatch } from './reconciliation/reconciliation.service.js';
import type { LedgerSum } from './reports/ledger-sums.js';
import { balanceSheet, pnlByDepartment, trialBalance } from './reports/statements.js';

const sum = (code: string, type: LedgerSum['type'], net: bigint, departmentId: LedgerSum['departmentId'] = null): LedgerSum => ({ code, name: code, type, net, departmentId });

describe('finance rules', () => {
  it('charges a fee only from bank to mobile money', () => {
    expect(transferFee({ kind: 'bank' }, { kind: 'momo' })).toBe(1_500n);
    expect(transferFee({ kind: 'momo' }, { kind: 'bank' })).toBe(0n);
  });
  it('uses the demo budget thresholds', () => {
    expect([0.79, 0.8, 1].map(budgetStatus)).toEqual(['on-track', 'warning', 'over']);
  });
  it('validates invoices and bills like the demo', () => {
    expect(invoiceIssueError({ customer: { name: '' }, issueDate: '2026-12-21', dueDate: '2026-12-20', lines: [] })).toBe('Choose who to bill.');
    const bill = { supplierName: 'X', supplierRef: '', billDate: '2026-12-18', dueDate: '2026-12-24', net: 550_000n, vat: 99_000n, withholding: 0n, ledgerCode: '5200' };
    expect(billError(bill)).toBe('Bill number is required.');
    expect(billTotal(bill)).toBe(649_000n);
    expect(setupAccountError({ kind: 'bank', name: 'BK', number: '12', openingBalance: 0n }, [])).toContain('6–20');
  });
  it('matches each book line once', () => {
    const line = { date: '2026-12-10', amount: -500n, description: 'fee' };
    expect(autoMatch([line, line], [{ id: 'a', date: '2026-12-11', direction: 'out', amount: 500n }])).toEqual(['a', undefined]);
  });
  it('builds balanced statements', () => {
    const sums = [sum('1001', 'asset', 900n), sum('3000', 'equity', -500n), sum('4000', 'income', -600n, 'real-estate'), sum('5200', 'expense', 200n, 'admin')];
    expect(trialBalance(sums).balanced).toBe(true);
    expect(balanceSheet(sums).balanced).toBe(true);
    const pnl = pnlByDepartment(sums, []);
    expect(pnl.net.total).toBe(400n);
    expect(pnl.net.values['real-estate']).toBe(600n);
    expect(pnl.net.values.shared).toBe(-200n);
  });
});
