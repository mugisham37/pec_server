import type { LedgerSum } from './ledger-sums.js';

/** Pure statement builders over ledger sums. */
export const total = (values: bigint[]) => values.reduce((s, v) => s + v, 0n);

export function profitAndLoss(sums: LedgerSum[]) {
  const byCode = new Map<string, { code: string; name: string; type: 'income' | 'expense'; amount: bigint }>();
  for (const s of sums) {
    if (s.type !== 'income' && s.type !== 'expense') continue;
    const row = byCode.get(s.code) ?? { code: s.code, name: s.name, type: s.type, amount: 0n };
    row.amount += s.type === 'income' ? -s.net : s.net;
    byCode.set(s.code, row);
  }
  const rows = [...byCode.values()].filter((r) => r.amount !== 0n);
  const income = total(rows.filter((r) => r.type === 'income').map((r) => r.amount));
  const expenses = total(rows.filter((r) => r.type === 'expense').map((r) => r.amount));
  return { rows, income, expenses, net: income - expenses, margin: income ? Number(income - expenses) / Number(income) : 0 };
}

export const PNL_COLUMNS = ['real-estate', 'events', 'ecommerce', 'shared'] as const;
export type PnlColumn = (typeof PNL_COLUMNS)[number];
export const colOf = (d: string | null): PnlColumn => (d === 'real-estate' || d === 'events' || d === 'ecommerce' ? d : 'shared');
/** Bought to resell or to run an event, and landlords' share of rent. */
const COST_OF_SALES = new Set(['5000', '5050', '5060', '5100', '5300']);

export function pnlByDepartment(current: LedgerSum[], comparison: LedgerSum[]) {
  const zero = (): Record<PnlColumn, bigint> => ({ 'real-estate': 0n, events: 0n, ecommerce: 0n, shared: 0n });
  const lines = new Map<string, { code: string; name: string; section: 'revenue' | 'cost' | 'opex'; values: Record<PnlColumn, bigint>; total: bigint; compare: bigint }>();
  const add = (s: LedgerSum, inCurrent: boolean) => {
    if (s.type !== 'income' && s.type !== 'expense') return;
    const section = s.type === 'income' ? 'revenue' : COST_OF_SALES.has(s.code) ? 'cost' : 'opex';
    const line = lines.get(s.code) ?? { code: s.code, name: s.name, section, values: zero(), total: 0n, compare: 0n };
    const amount = s.type === 'income' ? -s.net : s.net;
    if (inCurrent) {
      line.values[colOf(s.departmentId)] += amount;
      line.total += amount;
    } else line.compare += amount;
    lines.set(s.code, line);
  };
  for (const s of current) add(s, true);
  for (const s of comparison) add(s, false);
  const rows = [...lines.values()].filter((l) => l.total || l.compare).sort((a, b) => a.code.localeCompare(b.code));
  const combine = (f: (section: 'revenue' | 'cost' | 'opex') => bigint) => {
    const sum = (pick: (l: (typeof rows)[number]) => bigint) => total(rows.map((l) => f(l.section) * pick(l)));
    return {
      values: Object.fromEntries(PNL_COLUMNS.map((c) => [c, sum((l) => l.values[c])])) as Record<PnlColumn, bigint>,
      total: sum((l) => l.total),
      compare: sum((l) => l.compare),
    };
  };
  return {
    lines: rows,
    revenue: combine((s) => (s === 'revenue' ? 1n : 0n)),
    cost: combine((s) => (s === 'cost' ? 1n : 0n)),
    opex: combine((s) => (s === 'opex' ? 1n : 0n)),
    gross: combine((s) => (s === 'revenue' ? 1n : s === 'cost' ? -1n : 0n)),
    costs: combine((s) => (s === 'revenue' ? 0n : 1n)),
    net: combine((s) => (s === 'revenue' ? 1n : -1n)),
  };
}

/** One row per ledger code, departments merged. */
function byCode(sums: LedgerSum[]) {
  const map = new Map<string, LedgerSum>();
  for (const s of sums) map.set(s.code, { ...s, net: (map.get(s.code)?.net ?? 0n) + s.net });
  return [...map.values()].filter((r) => r.net !== 0n).sort((a, b) => a.code.localeCompare(b.code));
}

export function trialBalance(sums: LedgerSum[]) {
  const rows = byCode(sums).map((r) => ({ code: r.code, name: r.name, type: r.type, debit: r.net > 0n ? r.net : 0n, credit: r.net < 0n ? -r.net : 0n }));
  const totals = { debit: total(rows.map((r) => r.debit)), credit: total(rows.map((r) => r.credit)) };
  return { rows, totals, balanced: totals.debit === totals.credit };
}

/** Assets = liabilities + equity (retained earnings = income − expenses since the books start). */
export function balanceSheet(sums: LedgerSum[]) {
  const rows = byCode(sums);
  const pick = (type: LedgerSum['type'], sign: 1n | -1n) => rows.filter((r) => r.type === type).map((r) => ({ code: r.code, name: r.name, amount: sign * r.net }));
  const owed = pick('liability', -1n);
  // A tax account paid more than it accrued has a debit balance: show it as an asset, not a negative liability.
  const assets = [...pick('asset', 1n), ...owed.filter((l) => l.amount < 0n).map((l) => ({ ...l, name: `${l.name.replace(/ payable$/, '')} paid`, amount: -l.amount }))];
  const liabilities = owed.filter((l) => l.amount >= 0n);
  const retained = -total(rows.filter((r) => r.type === 'income' || r.type === 'expense').map((r) => r.net));
  const equity = [...pick('equity', -1n), { code: '3900', name: 'Retained earnings', amount: retained }];
  const sum = (x: { amount: bigint }[]) => total(x.map((l) => l.amount));
  const totals = { assets: sum(assets), liabilities: sum(liabilities), equity: sum(equity) };
  return { assets, liabilities, equity, totals, balanced: totals.assets === totals.liabilities + totals.equity };
}

export type Aging = { current: bigint; d1_30: bigint; d31_60: bigint; d60plus: bigint; total: bigint };
export function aging(items: { amount: bigint; daysLate: number }[]): Aging {
  const a: Aging = { current: 0n, d1_30: 0n, d31_60: 0n, d60plus: 0n, total: 0n };
  for (const { amount, daysLate } of items) {
    if (daysLate <= 0) a.current += amount;
    else if (daysLate <= 30) a.d1_30 += amount;
    else if (daysLate <= 60) a.d31_60 += amount;
    else a.d60plus += amount;
    a.total += amount;
  }
  return a;
}
