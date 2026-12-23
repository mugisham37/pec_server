import { createHash } from 'node:crypto';
import { addDays, addMonths, daysBetween, periodEnd } from '../domain/dates.js';
import type { TaxType } from '../domain/compliance.js';

export const TAX_LABEL: Record<TaxType, string> = { vat: 'VAT', paye: 'PAYE', wht: 'Withholding 15%', rssb: 'RSSB', 'cit-prepayment': 'CIT prepayment', cit: 'Corporate income tax' };
export const TAX_LEDGER: Record<TaxType, string> = { vat: '2200', paye: '2100', wht: '2300', rssb: '2400', 'cit-prepayment': '2500', cit: '2500' };
export const SALARIES_LEDGER = '5400';
export const VAT_INPUT_LEDGER = '1200';

export type Frequency = 'monthly' | 'quarterly' | 'yearly';
export type Obligation = { type: TaxType; name: string; rateBps: number | null; frequency: Frequency; dueDay: number; appliesTo: string };
export const DEFAULT_OBLIGATIONS: Obligation[] = [
  { type: 'vat', name: 'VAT', rateBps: 1800, frequency: 'monthly', dueDay: 15, appliesTo: 'Shop sales, tickets, invoices' },
  { type: 'paye', name: 'PAYE', rateBps: null, frequency: 'monthly', dueDay: 15, appliesTo: 'Salaries' },
  { type: 'wht', name: 'Withholding tax 15%', rateBps: 1500, frequency: 'monthly', dueDay: 15, appliesTo: 'Payments to service providers' },
  { type: 'rssb', name: 'RSSB pension & maternity', rateBps: 800, frequency: 'monthly', dueDay: 15, appliesTo: 'Salaries' },
  { type: 'cit-prepayment', name: 'CIT quarterly prepayment', rateBps: null, frequency: 'quarterly', dueDay: 31, appliesTo: 'Company profit' },
  { type: 'cit', name: 'Corporate income tax', rateBps: 3000, frequency: 'yearly', dueDay: 31, appliesTo: 'Company profit' },
];

/** "2026-12" | "2026-Q4" | "2026" → first and last day. */
export function periodRange(period: string): { start: string; end: string; months: string[] } {
  const year = period.slice(0, 4);
  const q = /-Q([1-4])$/.exec(period);
  const [first, count] = q ? [(Number(q[1]) - 1) * 3 + 1, 3] : period.length === 4 ? [1, 12] : [Number(period.slice(5)), 1];
  const months = Array.from({ length: count }, (_, i) => `${year}-${String(first + i).padStart(2, '0')}`);
  return { start: `${months[0]}-01`, end: periodEnd(months[count - 1]), months };
}

export function periodsOf(frequency: Frequency, year: number): string[] {
  if (frequency === 'yearly') return [String(year)];
  if (frequency === 'quarterly') return [1, 2, 3, 4].map((q) => `${year}-Q${q}`);
  return Array.from({ length: 12 }, (_, i) => `${year}-${String(i + 1).padStart(2, '0')}`);
}

/** RRA: day of the month after the period (yearly: third month after, i.e. 31 March), clamped to the month. */
export function dueDateOf(period: string, dueDay: number): string {
  const after = addDays(periodRange(period).end, 1);
  const month = period.length === 4 ? addMonths(after, 2) : after;
  const last = Number(periodEnd(month.slice(0, 7)).slice(8));
  return `${month.slice(0, 7)}-${String(Math.min(dueDay, last)).padStart(2, '0')}`;
}

export type TaxState = 'paid' | 'filed' | 'overdue' | 'due-soon' | 'upcoming';
export function taxState(r: { status: 'draft' | 'filed' | 'paid'; dueDate: string }, asOf: string): TaxState {
  if (r.status === 'paid') return 'paid';
  if (r.dueDate < asOf) return 'overdue';
  if (r.status === 'filed') return 'filed';
  return daysBetween(asOf, r.dueDate) <= 14 ? 'due-soon' : 'upcoming';
}

/** Stable uuid for things that have no row of their own (a month's payroll), used as a ledger source id. */
export function sourceUuid(...parts: string[]): string {
  const h = createHash('sha256').update(parts.join('|')).digest('hex');
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-5${h.slice(13, 16)}-8${h.slice(17, 20)}-${h.slice(20, 32)}`;
}

/** One-page PDF with plain text lines. shortcut: ASCII Helvetica only, use a real renderer for branded certificates. */
export function textPdf(lines: string[]): Buffer {
  const esc = (s: string) => s.replace(/[^\x20-\x7e]/g, '?').replace(/[\\()]/g, '\\$&');
  const stream = `BT /F1 12 Tf 60 780 Td 18 TL ${lines.map((l) => `(${esc(l)}) '`).join(' ')} ET`;
  const objects = [
    '<< /Type /Catalog /Pages 2 0 R >>',
    '<< /Type /Pages /Kids [3 0 R] /Count 1 >>',
    '<< /Type /Page /Parent 2 0 R /MediaBox [0 0 595 842] /Contents 4 0 R /Resources << /Font << /F1 5 0 R >> >> >>',
    `<< /Length ${stream.length} >>\nstream\n${stream}\nendstream`,
    '<< /Type /Font /Subtype /Type1 /BaseFont /Helvetica >>',
  ];
  let pdf = '%PDF-1.4\n';
  const offsets = objects.map((body, i) => {
    const at = pdf.length;
    pdf += `${i + 1} 0 obj\n${body}\nendobj\n`;
    return at;
  });
  const xref = pdf.length;
  pdf += `xref\n0 ${objects.length + 1}\n0000000000 65535 f \n${offsets.map((o) => `${String(o).padStart(10, '0')} 00000 n \n`).join('')}`;
  pdf += `trailer\n<< /Size ${objects.length + 1} /Root 1 0 R >>\nstartxref\n${xref}\n%%EOF`;
  return Buffer.from(pdf, 'latin1');
}
