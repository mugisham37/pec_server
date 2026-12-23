/** Pure read models and rules (port of pec_web selectors/real-estate*.ts). Money is bigint. */
import { addDays, daysBetween, periodEnd, periodOf, addMonths } from '../domain/dates.js';
import type { Book, InvoiceRow, LandlordRow, LeaseRow, PaymentRow, PayoutRow, PropertyRow, TicketRow, UnitRow } from './book.repository.js';

export const sumOf = <T>(rows: readonly T[], f: (row: T) => bigint) => rows.reduce((s, r) => s + f(r), 0n);
/** Basis points of a non-negative amount, half-up. */
export const commissionOn = (basis: bigint, bps: number) => (basis * BigInt(bps) + 5000n) / 10_000n;
export const ratio = (part: bigint, whole: bigint) => (whole ? Number(part) / Number(whole) : 0);

export const isActiveLease = (l: LeaseRow, asOf: string) => l.status === 'active' && l.start <= asOf && l.end >= asOf;

export type UnitStatus = 'occupied' | 'vacant' | 'maintenance' | 'reserved';
export function unitStatus(unit: UnitRow, leases: readonly LeaseRow[], asOf: string): UnitStatus {
  if (leases.some((l) => l.unitId === unit.id && isActiveLease(l, asOf))) return 'occupied';
  if (leases.some((l) => l.unitId === unit.id && l.status === 'active' && l.start > asOf)) return 'reserved';
  return unit.hold ?? 'vacant';
}

function countUnits(units: readonly UnitRow[], leases: readonly LeaseRow[], asOf: string) {
  const counts: Record<UnitStatus, number> = { occupied: 0, vacant: 0, maintenance: 0, reserved: 0 };
  for (const u of units) counts[unitStatus(u, leases, asOf)]++;
  return { total: units.length, ...counts, rate: units.length ? counts.occupied / units.length : 0 };
}

/** Occupancy of one property, or of all active properties. */
export function occupancy(book: Book, asOf: string, propertyId?: string) {
  const ids = new Set(book.properties.filter((p) => (propertyId ? p.id === propertyId : p.status === 'active')).map((p) => p.id));
  return countUnits(book.units.filter((u) => ids.has(u.propertyId)), book.leases, asOf);
}

export function paidOn(book: Book, invoiceId: string, asOf: string) {
  return sumOf(book.payments.filter((p) => p.rentInvoiceId === invoiceId && p.paidOn <= asOf), (p) => p.amount);
}

export type RentState = 'paid' | 'partial' | 'overdue' | 'due' | 'upcoming';
export function invoiceBalance(book: Book, inv: InvoiceRow, asOf: string) {
  const paid = paidOn(book, inv.id, asOf);
  const outstanding = inv.amount > paid ? inv.amount - paid : 0n;
  const state: RentState = outstanding === 0n ? 'paid' : inv.dueDate < asOf ? (paid ? 'partial' : 'overdue') : inv.dueDate === asOf ? 'due' : 'upcoming';
  return { paid, outstanding, state, daysLate: Math.max(0, daysBetween(inv.dueDate, asOf)) };
}

/** Unpaid charges due up to the end of this month (plus move-in charges of a lease not yet started), oldest first. */
export function leaseOpenItems(book: Book, leaseId: string, asOf: string) {
  const lease = book.leases.find((l) => l.id === leaseId);
  if (!lease) return [];
  const monthEnd = periodEnd(periodOf(asOf));
  const upcoming = lease.start > asOf;
  return book.invoices
    .filter((i) => i.leaseId === leaseId && (i.dueDate <= monthEnd || (upcoming && (i.kind === 'deposit' || i.period === periodOf(lease.start)))))
    .map((i) => {
      const b = invoiceBalance(book, i, asOf);
      return { id: i.id, dueDate: i.dueDate, period: i.period, kind: i.kind, amount: i.amount, paid: b.paid, balance: b.outstanding, daysLate: i.dueDate < asOf ? b.daysLate : 0 };
    })
    .filter((i) => i.balance > 0n)
    .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || (a.kind === 'deposit' ? -1 : 1));
}

export function leaseArrears(book: Book, leaseId: string, asOf: string) {
  const items = leaseOpenItems(book, leaseId, asOf);
  const late = items.filter((i) => i.dueDate < asOf);
  return {
    owedNow: sumOf(items, (i) => i.balance),
    overdue: sumOf(late, (i) => i.balance),
    daysLate: late.reduce((m, i) => Math.max(m, i.daysLate), 0),
    partial: late.some((i) => i.paid > 0n),
    items,
  };
}

/** Oldest-first split of a payment over the open charges. */
export function allocate<T extends { id: string; balance: bigint }>(items: readonly T[], amount: bigint) {
  let left = amount;
  const lines: { item: T; amount: bigint }[] = [];
  for (const item of items) {
    if (!left) break;
    const part = left < item.balance ? left : item.balance;
    left -= part;
    lines.push({ item, amount: part });
  }
  return lines;
}

export type AgingBucket = '1-15' | '16-30' | '30+';
export const agingBucket = (days: number): AgingBucket => (days > 30 ? '30+' : days > 15 ? '16-30' : '1-15');

/** Leases with rent past due, oldest first. */
export function arrearsRows(book: Book, asOf: string, propertyId?: string) {
  const ids = new Set(book.invoices.filter((i) => i.dueDate < asOf).map((i) => i.leaseId));
  return [...ids]
    .flatMap((leaseId) => {
      const a = leaseArrears(book, leaseId, asOf);
      if (a.overdue <= 0n) return [];
      const lease = book.leases.find((l) => l.id === leaseId)!;
      const unit = book.units.find((u) => u.id === lease.unitId)!;
      if (propertyId && unit.propertyId !== propertyId) return [];
      const lastPaidOn = book.payments.filter((p) => p.leaseId === leaseId).map((p) => p.paidOn).sort().at(-1) ?? null;
      return [{
        leaseId,
        leaseRef: lease.ref,
        tenantId: lease.tenantId,
        unit,
        propertyId: unit.propertyId,
        rent: lease.rent,
        balance: a.overdue,
        partial: a.partial,
        daysLate: a.daysLate,
        bucket: agingBucket(a.daysLate),
        lastPaidOn,
        lastReminderAt: lease.lastReminderAt,
      }];
    })
    .sort((a, b) => b.daysLate - a.daysLate || Number(b.balance - a.balance));
}

/** Payments grouped per receipt, newest first. */
export function receipts(book: Book) {
  const invoices = new Map(book.invoices.map((i) => [i.id, i]));
  const groups = new Map<string, { ref: string; paidAt: Date; paidOn: string; amount: bigint; method: PaymentRow['method']; reference: string; leaseId: string; leaseRef: string; tenantId: string; unit: UnitRow; propertyId: string; periods: string[]; createdBy: string | null }>();
  for (const p of book.payments) {
    const period = invoices.get(p.rentInvoiceId)?.period;
    const g = groups.get(p.ref);
    if (g) {
      g.amount += p.amount;
      if (period && !g.periods.includes(period)) g.periods.push(period);
      continue;
    }
    const lease = book.leases.find((l) => l.id === p.leaseId)!;
    const unit = book.units.find((u) => u.id === lease.unitId);
    if (!unit) continue;
    groups.set(p.ref, { ref: p.ref, paidAt: p.paidAt, paidOn: p.paidOn, amount: p.amount, method: p.method, reference: p.reference, leaseId: lease.id, leaseRef: lease.ref, tenantId: lease.tenantId, unit, propertyId: unit.propertyId, periods: period ? [period] : [], createdBy: p.createdBy });
  }
  return [...groups.values()].sort((a, b) => b.paidAt.getTime() - a.paidAt.getTime() || b.ref.localeCompare(a.ref));
}

export type Master = Pick<Book, 'landlords' | 'properties' | 'rates'>;

/** The commission rate agreed for a property in a month (history first, else the current agreement). */
export function rateFor(book: Master, property: PropertyRow, period: string) {
  const from = `${period}-01`;
  const at = (match: (r: Book['rates'][number]) => boolean) =>
    book.rates.filter((r) => r.source === 'rent' && match(r) && r.effectiveFrom <= from).sort((a, b) => a.effectiveFrom.localeCompare(b.effectiveFrom)).at(-1);
  const own = at((r) => r.propertyId === property.id);
  if (own ? own.rateBps !== null : property.commissionBps !== null) return (own ? own.rateBps : property.commissionBps)!;
  return at((r) => r.landlordId === property.landlordId && !r.propertyId)?.rateBps ?? book.landlords.find((l) => l.id === property.landlordId)?.commissionBps ?? 0;
}

/** Re-billed to tenants by PEC: not part of the landlord's rent. */
export const RECHARGES: readonly string[] = ['service-charge', 'utility'];
const depositInvoices = (book: Book) => new Set(book.invoices.filter((i) => i.kind === 'deposit' || RECHARGES.includes(i.kind)).map((i) => i.id));
const leaseProperty = (book: Book) => {
  const units = new Map(book.units.map((u) => [u.id, u.propertyId]));
  return new Map(book.leases.map((l) => [l.id, units.get(l.unitId)!]));
};

/** Rent collected (cash basis, deposits excluded) per property and month, summed in SQL. */
export type Collection = { propertyId: string; period: string; amount: bigint; payments: number };

/** PEC's commission on one month's collections. */
export function commissionEarned(book: Master, collections: Collection[], period: string) {
  return sumOf(collections.filter((c) => c.period === period), (c) => {
    const property = book.properties.find((x) => x.id === c.propertyId);
    return property ? commissionOn(c.amount, rateFor(book, property, period)) : 0n;
  });
}

/**
 * Landlord statement for a month: rent collected − commission − repairs charged to the landlord
 * ± carry-over = owed; payouts raised reduce it. Carry-over rolls forward from the first month with activity.
 */
export function landlordStatement(book: Book, landlord: LandlordRow, period: string, asOf: string) {
  const props = book.properties.filter((p) => p.landlordId === landlord.id);
  const propIds = new Set(props.map((p) => p.id));
  const propertyOf = leaseProperty(book);
  const deposit = depositInvoices(book);
  const payments = book.payments.filter((p) => propIds.has(propertyOf.get(p.leaseId)!) && !deposit.has(p.rentInvoiceId) && p.paidOn <= asOf);
  const repairs = book.tickets.filter((m) => propIds.has(m.propertyId) && m.status === 'done' && m.cost && (m.chargeTo ?? 'landlord') === 'landlord' && m.resolvedOn);
  const raisedAll = book.payouts.filter((p) => p.landlordId === landlord.id && p.status !== 'rejected');

  const month = (m: string, carried: bigint) => {
    const paid = payments.filter((p) => periodOf(p.paidOn) === m);
    const byProperty = props
      .map((property) => {
        const mine = paid.filter((p) => propertyOf.get(p.leaseId) === property.id);
        return { property, collected: sumOf(mine, (p) => p.amount), payments: new Set(mine.map((p) => p.ref)).size, rateBps: rateFor(book, property, m) };
      })
      .filter((r) => r.collected > 0n || r.property.status === 'active')
      .sort((a, b) => Number(b.collected - a.collected));
    // Commission per rate (not per property) so rounding matches the payout rule.
    const byRate = new Map<number, bigint>();
    for (const r of byProperty) byRate.set(r.rateBps, (byRate.get(r.rateBps) ?? 0n) + r.collected);
    const commission = sumOf([...byRate], ([bps, basis]) => commissionOn(basis, bps));
    const collected = sumOf(byProperty, (r) => r.collected);
    const expenses = repairs.filter((t) => periodOf(t.resolvedOn!) === m);
    const expensesTotal = sumOf(expenses, (t) => t.cost!);
    const owed = collected - commission - expensesTotal + carried;
    const payouts = raisedAll.filter((p) => p.period === m);
    const raised = sumOf(payouts, (p) => p.net);
    return { landlord, period: m, collected, byProperty, commission, expenses, expensesTotal, carried, owed, payouts, raised, remaining: owed - raised, dueDate: addDays(periodEnd(m), landlord.paymentDay) };
  };

  const first = [...payments.map((p) => periodOf(p.paidOn)), ...repairs.map((t) => periodOf(t.resolvedOn!)), ...raisedAll.map((p) => p.period)].sort()[0];
  let carried = 0n;
  for (let m = first ?? period; m < period; m = periodOf(addMonths(`${m}-01`, 1))) carried = month(m, carried).remaining;
  return month(period, carried);
}
export type Statement = ReturnType<typeof landlordStatement>;

export function payoutState(s: Statement) {
  const open = s.payouts.find((p) => p.status !== 'paid');
  if (open) return { state: open.status === 'approved' ? ('approved' as const) : ('awaiting' as const), payout: open };
  if (s.remaining > 0n) return { state: 'ready' as const };
  if (s.remaining < 0n) return { state: 'negative' as const };
  const paid = s.payouts.at(-1);
  return paid ? { state: 'paid' as const, payout: paid } : { state: 'nothing' as const };
}

export type SaleCommission = {
  id: string; ref: string; period: string; party: string; landlordId: string | null; basis: bigint; rateBps: number; amount: bigint;
  status: string; receivedAt: string | null; sourceRef: string | null;
  pendingAdjustment: { amount: bigint; reason: string; byId: string; at: Date } | null;
};
export type LedgerInput = Master & { collections: Collection[]; payouts: PayoutRow[]; sales: SaleCommission[] };

/** Rent commissions (derived per landlord per month) and sale fees (stored). */
export function commissionLedger(input: LedgerInput, periods: string[]) {
  const rent = periods.flatMap((period) =>
    input.landlords.flatMap((l) => {
      const byProperty = input.collections
        .filter((c) => c.period === period && c.amount > 0n)
        .flatMap((c) => {
          const property = input.properties.find((p) => p.id === c.propertyId && p.landlordId === l.id);
          return property ? [{ property, collected: c.amount, payments: c.payments, rateBps: rateFor(input, property, period) }] : [];
        })
        .sort((a, b) => Number(b.collected - a.collected));
      const collected = sumOf(byProperty, (r) => r.collected);
      if (!collected) return [];
      // Commission per rate (not per property) so rounding matches the payout rule.
      const byRate = new Map<number, bigint>();
      for (const r of byProperty) byRate.set(r.rateBps, (byRate.get(r.rateBps) ?? 0n) + r.collected);
      const commission = sumOf([...byRate], ([bps, basis]) => commissionOn(basis, bps));
      const paid = input.payouts.find((p) => p.landlordId === l.id && p.period === period && p.status === 'paid');
      return [{
        id: `rent-${l.id}-${period}`,
        ref: `COM-${period.replace('-', '')}-${l.slug}`,
        source: 'rent' as const,
        period,
        party: l.name,
        landlordSlug: l.slug,
        basis: collected,
        rateBps: Math.round(ratio(commission, collected) * 10_000),
        amount: commission,
        status: paid ? ('received' as const) : ('outstanding' as const),
        settledVia: 'payout' as const,
        receivedOn: paid?.paidOn ?? null,
        sourceRef: paid?.ref ?? null,
        byProperty: byProperty.map((p) => ({ name: p.property.name, basis: p.collected, amount: commissionOn(p.collected, p.rateBps), payments: p.payments })),
      }];
    }),
  );
  const sales = input.sales
    .filter((c) => periods.includes(c.period))
    .map((c) => ({
      id: c.id,
      ref: c.ref,
      source: 'sale' as const,
      period: c.period,
      party: c.party,
      landlordSlug: input.landlords.find((l) => l.id === c.landlordId)?.slug ?? null,
      basis: c.basis,
      rateBps: c.rateBps,
      amount: c.amount,
      status: c.status === 'paid' ? ('received' as const) : ('outstanding' as const),
      settledVia: 'direct' as const,
      receivedOn: c.receivedAt,
      sourceRef: c.sourceRef,
      pendingAdjustment: c.pendingAdjustment,
    }));
  return [...rent, ...sales].sort((a, b) => b.period.localeCompare(a.period) || Number(b.amount - a.amount));
}

export function leasesExpiring(book: Book, days: number, asOf: string) {
  const limit = addDays(asOf, days);
  return book.leases.filter((l) => isActiveLease(l, asOf) && l.end <= limit).sort((a, b) => a.end.localeCompare(b.end));
}

const OPEN_TICKET = ['open', 'assigned', 'in-progress'];

/** The running lease on a unit, else the next signed one. */
export function currentLease(book: Book, unitId: string, asOf: string) {
  const ls = book.leases.filter((l) => l.unitId === unitId && l.status === 'active');
  return ls.find((l) => isActiveLease(l, asOf)) ?? ls.filter((l) => l.start > asOf).sort((a, b) => a.start.localeCompare(b.start))[0];
}

export function unitRows(book: Book, propertyId: string, asOf: string) {
  return book.units
    .filter((u) => u.propertyId === propertyId)
    .map((unit) => {
      const lease = currentLease(book, unit.id, asOf);
      const a = lease ? leaseArrears(book, lease.id, asOf) : undefined;
      return {
        unit,
        status: unitStatus(unit, book.leases, asOf),
        lease,
        overdue: a?.overdue ?? 0n,
        daysLate: a?.daysLate ?? 0,
        ticket: book.tickets.find((m) => m.unitId === unit.id && OPEN_TICKET.includes(m.status)),
      };
    })
    .sort((a, b) => b.unit.floor - a.unit.floor || a.unit.label.localeCompare(b.unit.label, 'en', { numeric: true }));
}

export function propertyMonth(book: Book, propertyId: string, period: string, asOf: string) {
  const property = book.properties.find((p) => p.id === propertyId)!;
  const propertyOf = leaseProperty(book);
  const invs = book.invoices.filter((i) => propertyOf.get(i.leaseId) === propertyId && i.period === period && i.kind === 'rent');
  const due = sumOf(invs, (i) => i.amount);
  const collected = sumOf(invs, (i) => invoiceBalance(book, i, asOf).paid);
  const expenses = sumOf(book.tickets.filter((m) => m.propertyId === propertyId && m.cost && m.resolvedOn && periodOf(m.resolvedOn) === period), (m) => m.cost!);
  const bps = rateFor(book, property, period);
  const commission = commissionOn(collected, bps);
  return { period, due, collected, outstanding: due - collected, expenses, commission, bps, payout: collected - commission - expenses };
}

export function propertyStats(book: Book, propertyId: string, asOf: string) {
  const rows = unitRows(book, propertyId, asOf);
  const running = rows.filter((r) => r.status === 'occupied' && r.lease);
  const soon = addDays(asOf, 60);
  return {
    occupancy: occupancy(book, asOf, propertyId),
    rentRoll: sumOf(running, (r) => r.lease!.rent),
    listedRent: sumOf(rows, (r) => r.unit.rent),
    month: propertyMonth(book, propertyId, periodOf(asOf), asOf),
    overdueTenants: rows.filter((r) => r.overdue > 0n).length,
    overdueAmount: sumOf(rows, (r) => r.overdue),
    openTickets: book.tickets.filter((m) => m.propertyId === propertyId && OPEN_TICKET.includes(m.status)).length,
    endingSoon: running.filter((r) => r.lease!.end <= soon).length,
    floors: new Set(rows.map((r) => r.unit.floor)).size,
  };
}

/** One lease's standing; arrears win over the calendar. */
export function tenancyStatus(book: Book, lease: LeaseRow, asOf: string) {
  const a = leaseArrears(book, lease.id, asOf);
  const base = { owed: a.owedNow, overdue: a.overdue, daysLate: a.daysLate };
  const running = lease.status === 'active' && lease.end >= asOf;
  const status =
    a.overdue > 0n && running ? (a.partial ? ('partial' as const) : ('overdue' as const))
    : !running ? ('ended' as const)
    : lease.start > asOf ? ('upcoming' as const)
    : lease.notice ? ('notice' as const)
    : book.leases.some((l) => l.renewalOfId === lease.id && l.status === 'active') ? ('renewed' as const)
    : daysBetween(asOf, lease.end) <= 60 ? ('ending' as const)
    : ('active' as const);
  return { status, ...base };
}

export function depositHeld(book: Book, leaseId: string, asOf: string): bigint {
  const invs = book.invoices.filter((i) => i.leaseId === leaseId && i.kind === 'deposit');
  if (!invs.length) {
    const l = book.leases.find((x) => x.id === leaseId);
    return !l ? 0n : l.renewalOfId ? depositHeld(book, l.renewalOfId, asOf) : l.deposit;
  }
  return sumOf(invs, (i) => invoiceBalance(book, i, asOf).paid);
}

export function depositRefund(book: Book, leaseId: string, asOf: string) {
  const held = depositHeld(book, leaseId, asOf);
  const owed = leaseArrears(book, leaseId, asOf).overdue;
  return { held, owed, refund: held > owed ? held - owed : 0n };
}

export const MAINTENANCE_LIMIT = 500_000n;
export const SLA_DAYS = { urgent: 1, high: 3, medium: 7, low: 14 } as const;

export function ticketSla(t: Pick<TicketRow, 'status' | 'dueAt' | 'reportedAt' | 'priority'>, asOf: string) {
  if (t.status === 'done' || t.status === 'cancelled') return null;
  const d = daysBetween(t.dueAt ?? addDays(t.reportedAt.toISOString().slice(0, 10), SLA_DAYS[t.priority]), asOf);
  return { late: Math.max(0, d), dueToday: d === 0 };
}

export function maintenanceKpis(tickets: readonly TicketRow[], annualBudget: bigint, asOf: string) {
  const open = tickets.filter((m) => m.status !== 'done' && m.status !== 'cancelled');
  const fixDays = (from: string, to: string) => {
    const done = tickets.filter((m) => m.status === 'done' && m.resolvedOn && m.resolvedOn > from && m.resolvedOn <= to);
    return done.length ? done.reduce((s, m) => s + Math.max(0, daysBetween(m.reportedAt.toISOString().slice(0, 10), m.resolvedOn!)), 0) / done.length : null;
  };
  return {
    open: open.length,
    urgent: open.filter((m) => m.priority === 'urgent').length,
    late: open.filter((m) => (ticketSla(m, asOf)?.late ?? 0) > 0).length,
    avgDays: fixDays(addDays(asOf, -90), asOf),
    avgDaysPrev: fixDays(addDays(asOf, -180), addDays(asOf, -90)),
    spent: sumOf(tickets.filter((m) => m.status === 'done' && m.cost && m.resolvedOn && periodOf(m.resolvedOn) === periodOf(asOf)), (m) => m.cost!),
    budget: annualBudget / 12n,
  };
}

export const DEAL_FLOW = ['listed', 'offer', 'under-contract', 'completed'] as const;
export type Stage = (typeof DEAL_FLOW)[number] | 'withdrawn';
export const STAGE_NAME: Record<Stage, string> = { listed: 'Listed', offer: 'Offer', 'under-contract': 'Under contract', completed: 'Completed', withdrawn: 'Withdrawn' };
export type DealMoveInput = { buyer?: string; offerAmount?: bigint; offerExpires?: string; agreedPrice?: bigint; agreementDocument?: string; titleTransferOn?: string; reason?: string };
export type DealLike = { stage: Stage; price: bigint; agreedPrice: bigint | null; paid: bigint; buyer: string | null; agreementDocument: string | null };

/** Why a deal can't move to a stage with these details, or undefined if it can. */
export function dealMoveError(d: DealLike, to: Stage, input: DealMoveInput, asOf: string): string | undefined {
  if (d.stage === to) return 'The deal is already in this stage.';
  if (d.stage === 'completed') return "A completed sale can't be moved.";
  if (to === 'withdrawn') return input.reason?.trim() ? undefined : 'Add a reason for withdrawing the listing.';
  if (d.stage === 'withdrawn') return to === 'listed' ? undefined : 'Relist the property first.';
  const from = DEAL_FLOW.indexOf(d.stage);
  const target = DEAL_FLOW.indexOf(to);
  if (target < from) return to === 'listed' && d.stage === 'offer' ? undefined : 'Deals can only go back from Offer to Listed (offer declined).';
  if (target > from + 1) return `Move to ${STAGE_NAME[DEAL_FLOW[from + 1]!]} first.`;
  if (to === 'offer') {
    if (!(input.buyer ?? d.buyer)?.trim()) return 'Choose the buyer.';
    if (!input.offerAmount) return "Offer can't be 0.";
    if (!input.offerExpires || input.offerExpires <= asOf) return 'Offer expiry must be in the future.';
  }
  if (to === 'under-contract') {
    if (!input.agreedPrice) return 'Enter the agreed price.';
    if (!(input.agreementDocument ?? d.agreementDocument)) return 'Upload the signed sale agreement to move to Under contract.';
  }
  if (to === 'completed') {
    const owed = (d.agreedPrice ?? d.price) - d.paid;
    if (owed > 0n) return `Buyer still owes ${owed.toLocaleString('en-US')} RWF.`;
    if (!input.titleTransferOn) return 'Enter the title transfer date.';
    if (input.titleTransferOn > asOf) return "Title transfer date can't be in the future.";
  }
  return undefined;
}

/** URL-safe unique slug ("Kiyovu Residence" → "kiyovu-residence", then "-2"). */
export function uniqueSlug(name: string, taken: readonly string[]): string {
  const base = name.toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'property';
  if (!taken.includes(base)) return base;
  let n = 2;
  while (taken.includes(`${base}-${n}`)) n++;
  return `${base}-${n}`;
}
