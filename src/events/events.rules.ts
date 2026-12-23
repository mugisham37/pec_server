/** Pure event rules, ported from pec_web/src/data/selectors/events.ts with bigint money. */
import { createHmac, randomBytes, timingSafeEqual } from 'node:crypto';
import { addDays, daysBetween, kigaliDate } from '../domain/dates.js';
import type { Event, EventBudgetLine, TicketSale } from '../domain/events.js';
import { netFromGross } from '../domain/rules.js';
import { Money } from '../shared/money.js';

export type Category = EventBudgetLine['category'];
export const BUDGET_LABEL: Record<Category, string> = {
  venue: 'Venue',
  production: 'Production & sound',
  marketing: 'Marketing',
  staffing: 'Staffing',
  catering: 'Catering',
  logistics: 'Transport & logistics',
  security: 'Security',
};
const CHANNEL_LABEL: Record<TicketSale['channel'], string> = {
  'box-office': 'Box office',
  online: 'Online',
  'momo-link': 'MoMo payment link',
  corporate: 'Bank transfer (corporate)',
  imported: 'Imported (external)',
  comp: 'Complimentary',
  agent: 'Agent',
};
/** Static routes under /events: never a slug. */
const RESERVED = ['list', 'calendar', 'sell', 'check-in', 'reports', 'new', 'import', 'venues', 'overview', 'assignees', 'price-suggestions', 'stream', 'manage'];

export type OtherIncome = { id: string; kind: 'sponsorship' | 'vendor-fees'; label: string; amount: string; count: number; received: boolean };
export type EventLike = { id: string; capacity: number; status: Event['status']; startsAt: Date; endsAt: Date; otherIncome?: unknown };
export type TypeLike = { id: string; eventId: string; name: string; price: bigint; quantity: number; salesStart: string; sort: number | null };
export type SaleLike = {
  eventId: string;
  ticketTypeId: string;
  qty: number;
  total: bigint;
  status: TicketSale['status'];
  channel: TicketSale['channel'];
  soldAt: Date;
  /** How many sales this row sums up (snapshots group them in SQL). */
  n?: number;
};
export type BillLike = {
  id: string;
  ref: string;
  sourceId: string | null;
  description: string;
  ledgerCode: string;
  budgetCategory?: string | null;
  net: bigint;
  status: string;
  supplierName: string;
  receipted: boolean;
};
export type Snapshot = {
  types: TypeLike[];
  sales: SaleLike[];
  checkIns: { eventId: string; n?: number }[];
  budget: { eventId: string; category: Category; budgeted: bigint }[];
  bills: BillLike[];
};

const sum = <T>(xs: T[], f: (x: T) => bigint) => xs.reduce((a, x) => a + f(x), 0n);
const rowCount = (xs: { n?: number }[]) => xs.reduce((a, x) => a + (x.n ?? 1), 0);
const qty = (xs: { qty: number }[]) => xs.reduce((a, x) => a + x.qty, 0);
export const otherIncomeOf = (ev: { otherIncome?: unknown }) => (ev.otherIncome ?? []) as OtherIncome[];

export function slugFor(name: string, taken: string[]): string {
  const base =
    name
      .toLowerCase()
      .normalize('NFKD')
      .replace(/[^a-z0-9]+/g, '-')
      .replace(/^-|-$/g, '') || 'event';
  let s = RESERVED.includes(base) ? `${base}-event` : base;
  for (let i = 2; taken.includes(s); i++) s = `${base}-${i}`;
  return s;
}

/** VAT-inclusive total → the two ledger amounts. */
export function splitVat(total: bigint) {
  const { net, vat } = netFromGross(Money.toNumber(total));
  return { net: BigInt(net), vat: BigInt(vat) };
}

export function summary(ev: EventLike, s: Snapshot) {
  const all = s.sales.filter((x) => x.eventId === ev.id);
  const paid = all.filter((x) => x.status === 'paid');
  const sold = qty(paid);
  const revenue = sum(paid, (x) => x.total);
  const checkedIn = rowCount(s.checkIns.filter((c) => c.eventId === ev.id));
  const budget = sum(
    s.budget.filter((b) => b.eventId === ev.id),
    (b) => b.budgeted,
  );
  const cost = sum(
    s.bills.filter((b) => b.sourceId === ev.id),
    (b) => b.net,
  );
  const otherIncome = sum(otherIncomeOf(ev), (o) => BigInt(o.amount));
  const byType = s.types
    .filter((t) => t.eventId === ev.id)
    .sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0))
    .map((t) => {
      const mine = paid.filter((x) => x.ticketTypeId === t.id);
      const n = qty(mine);
      const held = qty(all.filter((x) => x.ticketTypeId === t.id && x.status === 'pending'));
      return { ticketType: t, sold: n, revenue: sum(mine, (x) => x.total), left: Math.max(0, t.quantity - n - held) };
    });
  return {
    sold,
    capacity: ev.capacity,
    sellThrough: ev.capacity ? sold / ev.capacity : 0,
    revenue,
    checkedIn,
    checkInRate: sold ? checkedIn / sold : 0,
    budget,
    cost,
    otherIncome,
    income: revenue + otherIncome,
    profit: revenue + otherIncome - cost,
    byType,
    comps: qty(paid.filter((x) => x.channel === 'comp')),
    refunded: qty(all.filter((x) => x.status === 'refunded')),
    pending: qty(all.filter((x) => x.status === 'pending')),
  };
}

export function alert(ev: EventLike, s: Snapshot, today: string, sm = summary(ev, s)) {
  if (ev.status === 'on-sale') {
    if (sm.sold >= sm.capacity) return { kind: 'sold-out', tone: 'success', text: 'Sold out' } as const;
    const types = s.types.filter((t) => t.eventId === ev.id);
    if (!types.length) return undefined;
    const start = types.map((t) => t.salesStart).sort()[0];
    const elapsed = Math.min(1, Math.max(0, daysBetween(start, today) / Math.max(1, daysBetween(start, kigaliDate(ev.startsAt)))));
    const pace = elapsed * sm.capacity;
    if (elapsed > 0.3 && sm.sold < pace * 0.6)
      return { kind: 'slow-sales', tone: 'warning', text: `${Math.round((1 - sm.sold / pace) * 100)}% below target` } as const;
  }
  if (ev.status === 'completed') return { kind: 'close', tone: 'warning', text: 'Ready to close' } as const;
  if (ev.status === 'closed')
    return sm.profit >= 0n ? ({ kind: 'profit', tone: 'success', text: 'Profit' } as const) : ({ kind: 'loss', tone: 'danger', text: 'Loss' } as const);
  return undefined;
}

/** Cumulative tickets per day plus a straight-line projection (last 14 days' rate) to the event. */
export function salesPace(ev: EventLike, s: Snapshot, today: string) {
  const eventDay = kigaliDate(ev.startsAt);
  const types = s.types.filter((t) => t.eventId === ev.id);
  const first = types.map((t) => t.salesStart).sort()[0] ?? addDays(eventDay, -30);
  const last = eventDay < today ? eventDay : today;
  const perDay = new Map<string, number>();
  for (const x of s.sales.filter((x) => x.eventId === ev.id && x.status === 'paid')) {
    const d = kigaliDate(x.soldAt);
    perDay.set(d, (perDay.get(d) ?? 0) + x.qty);
  }
  const points: { date: string; sold?: number; projected?: number }[] = [];
  let run = 0;
  for (let d = first; d <= last; d = addDays(d, 1)) points.push({ date: d, sold: (run += perDay.get(d) ?? 0) });
  const from = addDays(last, -14);
  let recent = 0;
  for (const [d, n] of perDay) if (d > from && d <= last) recent += n;
  let projected = run;
  if (last < eventDay) {
    if (points.length) points[points.length - 1].projected = run;
    for (let d = addDays(last, 1); d <= eventDay; d = addDays(d, 1)) {
      projected = Math.min(ev.capacity, projected + recent / 14);
      points.push({ date: d, projected: Math.round(projected) });
    }
  }
  return { points, sold: run, projected: Math.round(projected), capacity: ev.capacity };
}

export function categoryGroup(name: string): 'vip' | 'early' | 'regular' {
  const n = name.toLowerCase();
  if (n.includes('vip') || n.includes('table')) return 'vip';
  return n.includes('early') ? 'early' : 'regular';
}

export function dailyTicketSales(s: Pick<Snapshot, 'sales' | 'types'>, from: string, to: string) {
  const types = new Map(s.types.map((t) => [t.id, t]));
  const days = new Map<string, { date: string; vip: number; regular: number; early: number; amount: bigint; total: number }>();
  for (let d = from; d <= to; d = addDays(d, 1)) days.set(d, { date: d, vip: 0, regular: 0, early: 0, amount: 0n, total: 0 });
  for (const x of s.sales) {
    const row = x.status === 'paid' ? days.get(kigaliDate(x.soldAt)) : undefined;
    if (!row) continue;
    row[categoryGroup(types.get(x.ticketTypeId)?.name ?? '')] += x.qty;
    row.total += x.qty;
    row.amount += x.total;
  }
  return [...days.values()];
}

export function channelBreakdown(sales: SaleLike[]) {
  const paid = sales.filter((x) => x.status === 'paid');
  const total = qty(paid);
  return [...new Set(paid.map((x) => x.channel))]
    .map((channel) => {
      const mine = paid.filter((x) => x.channel === channel);
      const n = qty(mine);
      return { channel, label: CHANNEL_LABEL[channel], count: n, amount: sum(mine, (x) => x.total), share: total ? n / total : 0 };
    })
    .sort((a, b) => b.count - a.count);
}

const COST_PATTERNS: [Category, RegExp][] = [
  ['venue', /^venue/i],
  ['production', /sound|stage|production/i],
  ['marketing', /poster|marketing|ads/i],
  ['staffing', /usher|staff/i],
  ['catering', /cater/i],
  ['logistics', /transport|logistic|generator/i],
  ['security', /security/i],
];
// Bills entered without a category fall back to reading it off the description.
const categoryOf = (b: BillLike): Category => (b.budgetCategory as Category | null | undefined) ?? COST_PATTERNS.find(([, re]) => re.test(b.description))?.[0] ?? (b.ledgerCode === '5400' ? 'marketing' : 'production');

/** Budget vs actual (approved/paid bills, net of VAT). Spend in an unbudgeted category is listed too. */
export function eventCosts(eventId: string, s: Snapshot) {
  const bills = s.bills.filter((b) => b.sourceId === eventId);
  const budget = new Map(s.budget.filter((b) => b.eventId === eventId).map((b) => [b.category, b.budgeted]));
  return [...new Set([...budget.keys(), ...bills.map(categoryOf)])].map((category) => {
    const mine = bills.filter((b) => categoryOf(b) === category);
    return {
      category,
      label: BUDGET_LABEL[category],
      budget: budget.get(category) ?? 0n,
      actual: sum(mine, (b) => b.net),
      pending: sum(
        mine.filter((b) => b.status === 'pending-approval'),
        (b) => b.net,
      ),
      missingReceipts: mine.filter((b) => b.status === 'paid' && !b.receipted).map((b) => ({ billId: b.id, ref: b.ref, amount: b.net, vendor: b.supplierName })),
    };
  });
}

export function eventMoney(ev: EventLike, s: Snapshot, today: string) {
  const sm = summary(ev, s);
  const costs = eventCosts(ev.id, s);
  const other = otherIncomeOf(ev);
  const income = [
    { key: 'tickets', label: 'Ticket sales', amount: sm.revenue, detail: `${sm.sold} tickets · ${sm.byType.length} categories` },
    ...(['vendor-fees', 'sponsorship'] as const).flatMap((key) => {
      const xs = other.filter((o) => o.kind === key);
      if (!xs.length) return [];
      return [
        {
          key,
          label: key === 'sponsorship' ? 'Sponsorship' : 'Vendor stall fees',
          amount: sum(xs, (o) => BigInt(o.amount)),
          detail: xs.map((o) => o.label).join(', '),
        },
      ];
    }),
  ];
  const totalIncome = sum(income, (l) => l.amount);
  const spent = sum(costs, (c) => c.actual);
  const budget = sum(costs, (c) => c.budget);
  const upcoming = kigaliDate(ev.startsAt) >= today && ev.status !== 'cancelled';
  const more = upcoming && sm.sold ? (BigInt(salesPace(ev, s, today).projected - sm.sold) * sm.revenue) / BigInt(sm.sold) : 0n;
  const forecastCosts = upcoming && budget > spent ? budget : spent;
  return {
    income,
    totalIncome,
    costs,
    spent,
    budget,
    net: totalIncome - spent,
    forecast: { income: totalIncome + more, costs: forecastCosts, profit: totalIncome + more - forecastCosts, isForecast: upcoming },
  };
}

/** A loss, or a budgeted line more than 10% over, needs a written reason before closing. */
export const needsCloseReason = (m: { net: bigint; costs: { budget: bigint; actual: bigint }[] }) =>
  m.net < 0n || m.costs.some((c) => c.budget > 0n && c.actual * 10n > c.budget * 11n);

export function closeChecklist(
  ev: EventLike,
  s: Snapshot,
  requisitionStatuses: string[],
  now: Date,
) {
  const sales = s.sales.filter((x) => x.eventId === ev.id);
  const pending = rowCount(sales.filter((x) => x.status === 'pending'));
  const imported = qty(sales.filter((x) => x.channel === 'imported'));
  const open = requisitionStatuses.filter((r) => ['pending-approval', 'changes-requested', 'approved', 'paid'].includes(r)).length;
  const toReconcile = requisitionStatuses.filter((r) => r === 'receipts-submitted').length;
  const missing = eventCosts(ev.id, s).flatMap((c) => c.missingReceipts.map((m) => `${c.label}, ${m.vendor} ${m.amount.toLocaleString('en-US')} RWF`));
  const unpaid = otherIncomeOf(ev).filter((o) => !o.received);
  const ended = now >= ev.endsAt;
  const item = (id: string, label: string, detail: string, state: 'done' | 'warning' | 'blocked') => ({ id, label, detail, state });
  return [
    item('ended', 'Event has ended', ended ? 'Doors closed' : `Ends ${kigaliDate(ev.endsAt)}`, ended ? 'done' : 'blocked'),
    item('sales', 'All ticket sales recorded', pending ? `${pending} corporate orders unpaid` : 'All booked', pending ? 'blocked' : 'done'),
    item('imported', 'External sales imported', imported ? `${imported} tickets` : 'None to import', 'done'),
    item('refunds', 'Refunds completed', `${rowCount(sales.filter((x) => x.status === 'refunded'))} refunded`, 'done'),
    item(
      'requisitions',
      'Requisitions reconciled',
      open ? `${open} waiting for receipts` : toReconcile ? `${toReconcile} with Finance to reconcile` : 'All reconciled',
      open ? 'blocked' : toReconcile ? 'warning' : 'done',
    ),
    item('income', 'Vendor fees and sponsors received', unpaid.length ? `${unpaid.map((o) => o.label).join(', ')} outstanding` : 'All received', unpaid.length ? 'blocked' : 'done'),
    item('receipts', missing.length ? 'Receipt missing' : 'Receipts attached', missing.join('; ') || 'Every paid cost has a receipt', missing.length ? 'blocked' : 'done'),
  ];
}

export type Verdict = 'valid' | 'already-used' | 'not-found' | 'wrong-event' | 'wrong-gate' | 'refunded' | 'unpaid' | 'not-yet-open';

/** Door verdict for a ticket that exists. */
export function verdict(i: {
  eventId: string;
  ticket: { eventId: string; status: string };
  saleStatus: string;
  used: boolean;
  startsAt: Date;
  doorsOpenedAt: Date | null;
  typeGate: string | null;
  gate: string;
  now: Date;
  allowGate?: boolean;
}): Verdict {
  if (i.ticket.eventId !== i.eventId) return 'wrong-event';
  if (i.ticket.status === 'refunded' || i.ticket.status === 'cancelled' || i.saleStatus === 'refunded') return 'refunded';
  if (i.saleStatus === 'pending') return 'unpaid';
  if (i.ticket.status === 'used' || i.used) return 'already-used';
  if (!i.doorsOpenedAt && i.now.getTime() < i.startsAt.getTime() - 3_600_000) return 'not-yet-open';
  if (i.typeGate && i.typeGate !== i.gate && !i.allowGate) return 'wrong-gate';
  return 'valid';
}

/** Unguessable, so a typed code is as hard to forge as a scanned one. No 0/O/1/I. */
export function ticketCode(eventName: string) {
  const initials = eventName
    .split(/\s+/)
    .filter((w) => /^[A-Za-z]/.test(w))
    .slice(0, 2)
    .map((w) => w[0].toUpperCase())
    .join('')
    .padEnd(2, 'X');
  const alphabet = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
  return `TKT-${initials}-${[...randomBytes(8)].map((b) => alphabet[b % 32]).join('')}`;
}

type Signed = { id: string; companyId: string; eventId: string; code: string };
const signature = (secret: string, t: Signed) => createHmac('sha256', secret).update(`${t.companyId}.${t.eventId}.${t.id}.${t.code}`).digest('base64url');
/** QR payload of a ticket. */
export const qrToken = (secret: string, t: Signed) => `PEC1.${t.id}.${signature(secret, t)}`;
/** A scan is either a QR token or a typed code. */
export function parseScan(input: string): { ticketId: string; signature: string } | { code: string } {
  const [tag, ticketId, sig, more] = input.trim().split('.');
  if (tag === 'PEC1' && /^[0-9a-f-]{36}$/i.test(ticketId ?? '') && sig && !more) return { ticketId, signature: sig };
  return { code: input.trim().toUpperCase() };
}
export function verifyQr(secret: string, t: Signed, sig: string) {
  const a = Buffer.from(signature(secret, t));
  const b = Buffer.from(sig);
  return a.length === b.length && timingSafeEqual(a, b);
}
