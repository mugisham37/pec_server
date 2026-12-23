import type { PayrollCalc } from '../domain/payroll.js';
import { LEDGER } from '../finance/ledger/accounts.js';

type Row = Pick<PayrollCalc, 'gross'> & { departmentId: string };

/**
 * Dr salaries (gross, per department) and employer contributions;
 * Cr PAYE 2100, Cr RSSB 2400 (employee + employer), Cr net salaries payable 2700.
 */
export function payrollJournal(rows: readonly Row[], totals: PayrollCalc, departments: readonly string[]) {
  const employer = BigInt(totals.rssbTotal - totals.rssbEmployee);
  return [
    ...departments.map((d) => ({ account: LEDGER.salaries as string, departmentId: d, debit: BigInt(rows.filter((r) => r.departmentId === d).reduce((s, r) => s + r.gross, 0)) })),
    { account: LEDGER.employerContributions as string, departmentId: 'finance', debit: employer },
    { account: LEDGER.paye as string, departmentId: 'finance', credit: BigInt(totals.paye) },
    { account: LEDGER.rssb as string, departmentId: 'finance', credit: BigInt(totals.rssbTotal) },
    { account: LEDGER.salariesPayable as string, departmentId: 'finance', credit: BigInt(totals.net) },
  ];
}

export const PAYSLIP_TEMPLATE = `<h1>{{company}} · Payslip {{period}}</h1>
<p>{{name}} · RSSB {{rssbNumber}}</p>
<table>
<tr><td>Gross pay (RWF)</td><td>{{gross}}</td></tr>
<tr><td>PAYE</td><td>{{paye}}</td></tr>
<tr><td>Pension (employee)</td><td>{{pensionEE}}</td></tr>
<tr><td>Maternity (employee)</td><td>{{maternityEE}}</td></tr>
<tr><td>Community health (CBHI)</td><td>{{cbhi}}</td></tr>
<tr><td><strong>Net pay</strong></td><td><strong>{{net}}</strong></td></tr>
<tr><td>Employer pension, maternity and hazards</td><td>{{pensionER}} + {{maternityER}} + {{hazardsER}}</td></tr>
</table>`;
