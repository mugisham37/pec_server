import { AppError } from '../shared/errors.js';
import type { BankStatementParser, StatementLine } from './provider.types.js';

const whole = (v: string) => {
  const n = v.replace(/[\s"]/g, '').replace(/,(?=\d{3}(\D|$))/g, '').replace(',', '.');
  if (!n) return 0n;
  if (!/^-?\d+(\.0*)?$/.test(n)) throw new AppError('invalid', `"${v}" is not a whole RWF amount.`);
  return BigInt(n.split('.')[0]!);
};
const isoDate = (v: string) => {
  const s = v.trim();
  const dmy = s.match(/^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/);
  const out = dmy ? `${dmy[3]}-${dmy[2]!.padStart(2, '0')}-${dmy[1]!.padStart(2, '0')}` : s.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(out)) throw new AppError('invalid', `"${v}" is not a date.`);
  return out;
};
const cells = (line: string, sep: string) => [...line.matchAll(new RegExp(`("(?:[^"]|"")*"|[^${sep}]*)(${sep}|$)`, 'g'))].map((m) => m[1]!.replace(/^"|"$/g, '').replace(/""/g, '"').trim());

/** Header row with date, description and either amount or debit/credit (money out / money in). Comma or semicolon. */
export const csvStatement: BankStatementParser = {
  parse(content): StatementLine[] {
    const [head, ...rows] = content.replace(/^﻿/, '').split(/\r?\n/).filter((l) => l.trim());
    if (!head) return [];
    const sep = head.includes(';') ? ';' : ',';
    const names = cells(head, sep).map((h) => h.toLowerCase());
    const col = (...keys: string[]) => names.findIndex((n) => keys.some((k) => n.includes(k)));
    const [date, text, amount, debit, credit] = [col('date'), col('description', 'details', 'narration'), col('amount'), col('debit', 'money out'), col('credit', 'money in')];
    if (date < 0 || text < 0 || (amount < 0 && (debit < 0 || credit < 0))) throw new AppError('invalid', 'The CSV needs date, description and amount (or debit and credit) columns.');
    return rows.map((row) => {
      const c = cells(row, sep);
      const value = amount >= 0 ? whole(c[amount] ?? '') : whole(c[credit] ?? '') - whole(c[debit] ?? '');
      return { date: isoDate(c[date] ?? ''), description: c[text] || 'Bank line', amount: value };
    });
  },
};

/** SWIFT MT940: each `:61:` statement line with its `:86:` narrative. */
export const mt940Statement: BankStatementParser = {
  parse(content): StatementLine[] {
    const fields = content.split(/\r?\n(?=:\d{2}[A-Z]?:|-\}|-$)/);
    const out: StatementLine[] = [];
    for (const field of fields) {
      const line = field.match(/^:61:(\d{2})(\d{2})(\d{2})(?:\d{4})?(R?[CD])[A-Z]?(\d+,\d*)[A-Z][A-Z0-9]{3}([^\r\n]*)/);
      if (line) {
        const [, y, m, d, mark, value, ref] = line;
        // RC = reversal of a credit (money out), RD = reversal of a debit (money in).
        const sign = mark === 'C' || mark === 'RD' ? 1n : -1n;
        out.push({ date: `20${y}-${m}-${d}`, amount: sign * whole(value!.replace(/,$/, '')), description: ref!.replace('//', ' ').trim() || 'Bank line' });
      } else if (field.startsWith(':86:') && out.length) {
        const last = out.at(-1)!;
        last.description = `${field.slice(4).replace(/\s*\r?\n/g, ' ').trim()} ${last.description}`.trim().slice(0, 500);
      }
    }
    return out;
  },
};

export const statementParsers = { csv: csvStatement, mt940: mt940Statement };
