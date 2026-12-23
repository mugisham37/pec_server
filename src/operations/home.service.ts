import { Injectable } from '@nestjs/common';
import { and, eq, ne, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { addDays } from '../domain/dates.js';
import { check, type Module } from '../domain/permissions.js';
import { assertCan, toPermissionUser, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { ApprovalsDeskService } from './approvals-desk.service.js';
import { HomeRepository } from './home.repository.js';
import { RequisitionsRepository } from './requisitions.repository.js';
import { RequisitionsService } from './requisitions.service.js';
import { RECEIPTS_DUE_DAYS, requisitionTotal } from './rules.js';
import { requisitions } from '../database/schema/operations.js';

export type Kpi = { id: string; label: string; value: bigint | number; money?: boolean; delta?: number; vs?: string; sub?: string; flag?: string; href: string; trend?: (bigint | number)[] };
type Range = { from: string; to: string; prevFrom: string; prevTo: string; vs: string };

export function homeRange(range: 'today' | 'week' | 'month', asOf: string): Range {
  const n = range === 'today' ? 1 : range === 'week' ? 7 : 30;
  const from = addDays(asOf, 1 - n);
  return { from, to: asOf, prevFrom: addDays(from, -n), prevTo: addDays(from, -1), vs: range === 'today' ? 'vs yesterday' : `vs previous ${n} days` };
}
export const change = (now: bigint | number, before: bigint | number) => (Number(before) ? (Number(now) - Number(before)) / Math.abs(Number(before)) : undefined);

/** Which KPI cards each role sees (S06). */
export function kpiPlan(role: string, department: string | null): string[] {
  switch (role) {
    case 'ceo':
    case 'finance-manager':
      return ['approvals', 'cash', 'receivables', 'bills-due'];
    case 'accountant':
      return ['cash', 'receivables', 'bills-due', 'my-requests'];
    case 'system-admin':
      return ['invites', 'failed-logins', 'audit-events', 'my-requests'];
    case 'auditor':
      return ['audit-events', 'cash', 'receivables', 'access-ends'];
    case 'door-staff':
      return ['check-ins', 'my-sales', 'tickets', 'events-week'];
    case 'department-manager':
      if (department === 'real-estate') return ['rent-collected', 'arrears', 'occupancy', 'approvals'];
      if (department === 'ecommerce') return ['shop-revenue', 'orders', 'low-stock', 'approvals'];
      return ['tickets', 'ticket-revenue', 'events-week', 'approvals'];
    default:
      if (department === 'real-estate') return ['rent-collected', 'arrears', 'maintenance', 'my-requests'];
      if (department === 'ecommerce') return ['orders', 'shop-revenue', 'to-ship', 'my-requests'];
      return ['tickets', 'ticket-revenue', 'events-week', 'my-requests'];
  }
}

/** The module a card reads; a role whose saved matrix no longer allows it doesn't get the number. */
const KPI_MODULE: Record<string, Module> = {
  cash: 'accounts', receivables: 'invoices', 'bills-due': 'invoices', 'audit-events': 'audit-log', 'failed-logins': 'users', invites: 'users',
  tickets: 'events', 'ticket-revenue': 'events', 'my-sales': 'events', 'check-ins': 'events', 'events-week': 'events',
  'rent-collected': 'real-estate', arrears: 'real-estate', occupancy: 'real-estate', maintenance: 'real-estate',
  orders: 'ecommerce', 'shop-revenue': 'ecommerce', 'to-ship': 'ecommerce', 'low-stock': 'ecommerce',
};

/** Home dashboards and company overview: read models only. */
@Injectable()
export class HomeService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly db: HomeRepository,
    private readonly reqs: RequisitionsRepository,
    private readonly requisitions: RequisitionsService,
    private readonly desk: ApprovalsDeskService,
  ) {}

  private may(user: SessionUser, module: Module) {
    return check(toPermissionUser(user), module, 'view', { asOf: this.clock.today(), grants: user.permissions }).ok;
  }

  async kpis(user: SessionUser, range: 'today' | 'week' | 'month') {
    const r = homeRange(range, this.clock.today());
    const ids = kpiPlan(user.role, user.departmentId).filter((id) => !KPI_MODULE[id] || this.may(user, KPI_MODULE[id]));
    const waiting = ids.includes('approvals') ? await this.desk.decidable() : [];
    return this.tx.withTx(async (tx) => {
      const items: Kpi[] = [];
      for (const id of ids) {
        if (id === 'approvals') {
          const sum = waiting.reduce((s, a) => s + a.amount, 0n);
          items.push({ id, label: 'Waiting for your decision', value: waiting.length, sub: waiting.length ? `${sum.toLocaleString('en-US')} RWF in total` : "You're all caught up", href: '/approvals' });
          continue;
        }
        const kpi = await this.kpi(tx, user, id, r);
        if (kpi) items.push(kpi);
      }
      return { items };
    });
  }

  private async kpi(tx: Tx, user: SessionUser, id: string, r: Range): Promise<Kpi | undefined> {
    const today = this.clock.today();
    const day = (c: string) => this.db.day(c);
    const value = (q: SQL) => this.db.value(tx, q);
    const count = async (q: SQL) => Number(await value(q));
    /** Current vs previous period, plus a 7-day sparkline. */
    const trended = async (label: string, href: string, fn: (from: string, to: string) => Promise<bigint>, money: boolean) => {
      const now = await fn(r.from, r.to);
      const trend: (bigint | number)[] = [];
      for (let i = 6; i >= 0; i--) {
        const d = addDays(r.to, -i);
        const v = await fn(d, d);
        trend.push(money ? v : Number(v));
      }
      return { id, label, href, money, value: money ? now : Number(now), delta: change(now, await fn(r.prevFrom, r.prevTo)), vs: r.vs, trend };
    };
    switch (id) {
      case 'tickets':
        return trended('Tickets sold', '/events/list', (f, t) => value(sql`select coalesce(sum(qty), 0) as v from events.ticket_sales where status = 'paid' and ${day('sold_at')} between ${f} and ${t}`), false);
      case 'ticket-revenue':
        return trended('Ticket revenue', '/finance/transactions?type=in', (f, t) => value(sql`select coalesce(sum(total), 0) as v from events.ticket_sales where status = 'paid' and ${day('sold_at')} between ${f} and ${t}`), true);
      case 'my-sales': {
        const [row] = await this.db.rows<{ total: string; qty: string }>(tx, sql`select coalesce(sum(total), 0) as total, coalesce(sum(qty), 0) as qty from events.ticket_sales where seller_id = ${user.userId} and status = 'paid' and ${day('sold_at')} between ${r.from} and ${r.to}`);
        return { id, label: 'My ticket sales', value: BigInt(row.total), money: true, sub: `${row.qty} tickets`, href: '/events/sell' };
      }
      case 'check-ins':
        return trended('Guests checked in', '/events/list', (f, t) => value(sql`select count(*) as v from events.check_ins where not conflict and ${day('at')} between ${f} and ${t}`), false);
      case 'events-week':
        return { id, label: 'Events in the next 7 days', href: '/events/list', value: await count(sql`select count(*) as v from events.events where status <> 'cancelled' and ${day('starts_at')} between ${today} and ${addDays(today, 6)}`) };
      case 'my-requests': {
        const mine = await this.reqs.list(tx, and(eq(requisitions.requesterId, user.userId), ne(requisitions.status, 'cancelled'), ne(requisitions.status, 'rejected'), ne(requisitions.status, 'reconciled')));
        const action = mine.filter((x) => x.status === 'changes-requested' || x.status === 'paid').length;
        return {
          id, label: 'My open requests', money: true, href: '/requisitions?scope=mine',
          value: mine.reduce((s, x) => s + requisitionTotal(x.items), 0n),
          sub: `${mine.length} open request${mine.length === 1 ? '' : 's'}`,
          flag: action ? `${action} need${action === 1 ? 's' : ''} your action` : undefined,
        };
      }
      case 'rent-collected':
        return trended('Rent collected', '/real-estate/rent', (f, t) => value(sql`select coalesce(sum(amount), 0) as v from real_estate.rent_payments where ${day('paid_at')} between ${f} and ${t}`), true);
      case 'arrears': {
        const a = await this.db.arrears(tx, today);
        return { id, label: 'Rent overdue', value: a.total, money: true, sub: `${a.tenants} tenant${a.tenants === 1 ? '' : 's'} behind`, href: '/real-estate/rent?status=overdue' };
      }
      case 'occupancy': {
        const o = await this.db.occupancy(tx);
        return { id, label: 'Vacant units', value: o.vacant, sub: `${Math.round(o.rate * 100)}% occupied`, href: '/real-estate/properties' };
      }
      case 'maintenance': {
        const own = user.role === 'department-staff' ? sql`and (assignee_id = ${user.userId} or created_by = ${user.userId})` : sql``;
        const [row] = await this.db.rows<{ open: string; urgent: string }>(tx, sql`select count(*) as open, count(*) filter (where priority in ('urgent', 'high')) as urgent from real_estate.maintenance_tickets where status not in ('done', 'cancelled') ${own}`);
        const urgent = Number(row.urgent);
        return { id, label: user.role === 'department-staff' ? 'My maintenance tickets' : 'Open maintenance', value: Number(row.open), flag: urgent ? `${urgent} high priority` : undefined, href: '/real-estate/maintenance' };
      }
      case 'orders':
        return trended('Orders placed', '/ecommerce/orders', (f, t) => value(sql`select count(*) as v from ecommerce.orders where status <> 'draft' and ${day('placed_at')} between ${f} and ${t}`), false);
      case 'shop-revenue':
        return trended('Shop revenue', '/ecommerce', (f, t) => this.db.shopRevenue(tx, f, t), true);
      case 'to-ship':
        return { id, label: 'Orders to ship', href: '/ecommerce/orders?status=processing', value: await count(sql`select count(*) as v from ecommerce.orders where status in ('confirmed', 'processing')`) };
      case 'low-stock': {
        const s = await this.db.stock(tx);
        return { id, label: 'Low or out of stock', value: s.low, flag: s.out ? `${s.out} out of stock` : undefined, href: '/ecommerce/inventory' };
      }
      case 'cash': {
        const rows = await this.db.cash(tx);
        return { id, label: 'Cash available', value: rows.reduce((s, a) => s + BigInt(a.balance), 0n), money: true, sub: `Across ${rows.length} accounts`, href: '/finance/accounts' };
      }
      case 'receivables': {
        const a = await this.db.receivables(tx, today);
        return { id, label: 'Owed to us (invoices)', value: a.total, money: true, flag: a.overdue ? `${a.overdue.toLocaleString('en-US')} RWF overdue` : undefined, href: '/finance/invoices' };
      }
      case 'bills-due': {
        const [row] = await this.db.rows<{ total: string; n: string; late: string }>(tx, sql`select coalesce(sum(net + vat - withholding), 0) as total, count(*) as n, count(*) filter (where due_date < ${today}) as late from finance.bills where status = 'approved' and due_date <= ${addDays(today, 7)}`);
        return { id, label: 'Bills due in 7 days', value: BigInt(row.total), money: true, sub: `${row.n} bill${row.n === '1' ? '' : 's'}`, flag: Number(row.late) ? 'Some are overdue' : undefined, href: '/finance/bills' };
      }
      case 'invites':
        return { id, label: 'Invites not accepted', value: await count(sql`select count(*) as v from identity.users where status = 'invited'`), href: '/settings/users' };
      case 'failed-logins':
        return { id, label: 'Failed sign-ins (7 days)', value: await count(sql`select count(*) as v from identity.login_events where not success and ${day('at')} >= ${addDays(today, -6)}`), href: '/audit-log' };
      case 'audit-events':
        return trended('Recorded changes', '/audit-log', (f, t) => value(sql`select count(*) as v from records.audit_events where ${day('at')} between ${f} and ${t}`), false);
      case 'access-ends': {
        if (!user.accessEndsAt) return undefined;
        const days = Math.max(0, Math.round((Date.parse(user.accessEndsAt) - Date.parse(today)) / 86_400_000));
        return { id, label: 'Your access ends in', value: days, sub: `days · ${user.accessEndsAt}`, href: '/profile' };
      }
      default:
        return undefined;
    }
  }

  /** Everything waiting on this person, soonest first. */
  async tasks(user: SessionUser) {
    const decisions = await this.desk.decidable();
    return this.tx.withTx(async (tx) => {
      const today = this.clock.today();
      type Task = { id: string; kind: string; title: string; context: string; due: string; done: boolean; href: string; action: string; taskId?: string };
      const tasks: Task[] = [];
      const eventTasks = await this.db.rows<{ id: string; title: string; due: string; done: boolean; name: string; slug: string }>(
        tx,
        sql`select t.id, t.title, t.due::text as due, t.done_at is not null as done, e.name, e.slug
            from events.event_tasks t join events.events e on e.id = t.event_id
            where t.assignee_id = ${user.userId} and (t.done_at is null or ${this.db.day('t.done_at')} >= ${addDays(today, -1)})`,
      );
      for (const t of eventTasks) tasks.push({ id: t.id, taskId: t.id, kind: 'event-task', title: t.title, context: `${t.name} · Event task`, due: t.due, done: t.done, href: `/events/${t.slug}/tasks`, action: 'Open' });
      const mine = await this.reqs.list(tx, and(eq(requisitions.requesterId, user.userId), sql`${requisitions.status} in ('paid', 'changes-requested')`));
      for (const r of mine) {
        if (r.status === 'paid' && r.payment) {
          tasks.push({ id: `rcp-${r.id}`, kind: 'receipts', title: `Add receipts for ${r.ref}`, context: `${r.title} · ${requisitionTotal(r.items).toLocaleString('en-US')} RWF`, due: addDays(r.payment.paidAt.slice(0, 10), RECEIPTS_DUE_DAYS), done: false, href: `/requisitions/${r.ref}/reconcile`, action: 'Add receipts' });
        } else if (r.status === 'changes-requested') {
          tasks.push({ id: `chg-${r.id}`, kind: 'changes', title: `Update ${r.ref}`, context: `${r.title} · changes requested`, due: r.neededBy, done: false, href: `/requisitions/${r.ref}`, action: 'Update' });
        }
      }
      for (const a of decisions) {
        tasks.push({ id: `dec-${a.id}`, kind: 'decision', title: `Decide on ${a.subjectRef}`, context: `${a.title} · ${a.amount.toLocaleString('en-US')} RWF`, due: a.dueAt.toISOString().slice(0, 10), done: false, href: `/approvals/${a.subjectType}/${a.subjectRef}`, action: 'Review' });
      }
      const maintenance = await this.db.rows<{ id: string; title: string; ref: string; priority: string; due: string }>(
        tx,
        sql`select id, title, ref, priority, coalesce(due_at, ${this.db.day('created_at')})::text as due from real_estate.maintenance_tickets
            where assignee_id = ${user.userId} and status not in ('done', 'cancelled')`,
      );
      for (const m of maintenance) tasks.push({ id: m.id, kind: 'maintenance', title: m.title, context: `${m.ref} · ${m.priority} priority`, due: m.due, done: false, href: `/real-estate/maintenance/${m.ref}`, action: 'Open' });
      return { items: tasks.sort((a, b) => Number(a.done) - Number(b.done) || a.due.localeCompare(b.due)) };
    });
  }

  upcomingEvents(user: SessionUser, days: number) {
    assertCan(user, 'events', 'view');
    const today = this.clock.today();
    return this.tx.withTx(async (tx) => ({
      items: await this.db.rows(
        tx,
        sql`select e.id, e.slug, e.name, e.venue, e.status, e.starts_at as "startsAt", e.capacity,
                   coalesce(sum(s.qty) filter (where s.status = 'paid'), 0)::int as sold,
                   coalesce(sum(s.total) filter (where s.status = 'paid'), 0)::text as revenue
            from events.events e left join events.ticket_sales s on s.event_id = e.id
            where e.status <> 'cancelled' and ${this.db.day('e.starts_at')} between ${today} and ${addDays(today, days - 1)}
            group by e.id order by e.starts_at`,
      ),
    }));
  }

  myRequests(user: SessionUser) {
    return this.tx.withTx(async (tx) => {
      const mine = await this.reqs.list(tx, and(eq(requisitions.requesterId, user.userId), ne(requisitions.status, 'cancelled')), 20);
      return { items: await this.requisitions.rows(tx, user, mine) };
    });
  }

  /** My notifications plus changes to my own requests (by me or others), newest first. */
  activity(user: SessionUser, limit: number) {
    return this.tx.withTx(async (tx) => ({
      items: await this.db.rows(
        tx,
        sql`(select n.id, n.created_at as at, n.title as text, n.href, n.read_at is null as unread, 'notification' as kind, null::uuid as "actorId"
             from records.notifications n where n.user_id = ${user.userId} order by n.created_at desc limit ${limit})
            union all
            (select a.id, a.at,
                    case when a.actor_id = ${user.userId} then 'You' else coalesce(split_part(u.name, ' ', 1), 'Someone') end
                      || ' ' || lower(left(a.summary, 1)) || substr(a.summary, 2),
                    case when a.entity_type = 'requisition' then '/requisitions/' || a.entity_ref end,
                    false, 'audit', a.actor_id
             from records.audit_events a left join identity.users u on u.id = a.actor_id
             where a.actor_id = ${user.userId}
                or (a.entity_type = 'requisition' and a.entity_id in (select r.id::text from operations.requisitions r where r.requester_id = ${user.userId}))
             order by a.at desc limit ${limit})
            order by at desc limit ${limit}`,
      ),
    }));
  }

  /** S07: KPIs, units, requisitions, taxes and alerts for a period and the one before it. */
  overview(user: SessionUser, cur: { from: string; to: string }, prev: { from: string; to: string }) {
    assertCan(user, 'reports', 'view');
    // Department-bound roles have a department-only view of reports; the company overview is not theirs.
    this.assertCompanyWide(user);
    const today = this.clock.today();
    return this.tx.withTx(async (tx) => {
      const p = await this.db.profitAndLoss(tx, cur.from, cur.to);
      const q = await this.db.profitAndLoss(tx, prev.from, prev.to);
      const accounts = await this.db.cash(tx);
      const byKind: Record<string, bigint> = { bank: 0n, momo: 0n, cash: 0n };
      for (const a of accounts) byKind[a.kind] += BigInt(a.balance);
      const arrears = await this.db.arrears(tx, today);
      const invoices = await this.db.receivables(tx, today);
      const occupancy = await this.db.occupancy(tx);
      const stock = await this.db.stock(tx);
      const [ev] = await this.db.rows<{ events: string; sold: string; orders: string }>(
        tx,
        sql`select (select count(*) from events.events where ${this.db.day('starts_at')} between ${cur.from} and ${cur.to}) as events,
                   (select coalesce(sum(qty), 0) from events.ticket_sales where status = 'paid' and ${this.db.day('sold_at')} between ${cur.from} and ${cur.to}) as sold,
                   (select count(*) from ecommerce.orders where ${this.db.day('placed_at')} between ${cur.from} and ${cur.to}) as orders`,
      );
      const footnotes: Record<string, { text: string; alert?: { text: string; href: string } }> = {
        'real-estate': { text: `Occupancy ${Math.round(occupancy.rate * 100)}%`, alert: arrears.tenants ? { text: `${arrears.tenants} tenants overdue`, href: '/real-estate/rent?status=overdue' } : undefined },
        events: { text: `${ev.events} events · ${ev.sold} tickets sold` },
        ecommerce: { text: `${ev.orders} orders`, alert: stock.low ? { text: `${stock.low} products low on stock`, href: '/ecommerce/inventory?stock=low' } : undefined },
      };
      const units = [];
      for (const department of ['real-estate', 'events', 'ecommerce']) {
        const now = await this.db.profitAndLoss(tx, cur.from, cur.to, department);
        const before = await this.db.profitAndLoss(tx, prev.from, prev.to, department);
        units.push({ department, revenue: now.income, expenses: now.expenses, profit: now.net, margin: now.margin, marginDelta: before.income ? now.margin - before.margin : undefined, footnote: footnotes[department] });
      }
      const groups = await this.db.rows<{ id: string; count: number; amount: string }>(
        tx,
        sql`select case when r.status in ('pending-approval', 'changes-requested') then 'pending'
                        when r.status in ('paid', 'receipts-submitted', 'reconciled') then 'paid'
                        else r.status::text end as id,
                   count(*)::int as count,
                   coalesce(sum((select sum(i.qty * i.unit_price) from operations.requisition_items i where i.requisition_id = r.id)), 0)::text as amount
            from operations.requisitions r
            where r.status not in ('draft', 'cancelled') and ${this.db.day('r.submitted_at')} between ${cur.from} and ${cur.to}
            group by 1`,
      );
      const labels = { pending: 'Pending', approved: 'Approved', paid: 'Paid', rejected: 'Rejected' };
      // shortcut: draft returns show no estimate; compliance owns that computation.
      const taxes = await this.db.rows(
        tx,
        sql`select id, ref, type, period, due_date::text as "dueDate", status, filed_amount::text as amount
            from compliance.tax_returns where status <> 'paid' and due_date <= ${addDays(today, 60)} order by due_date`,
      );
      return {
        kpis: {
          revenue: p.income,
          expenses: p.expenses,
          net: p.net,
          margin: p.margin,
          deltas: { revenue: change(p.income, q.income), expenses: change(p.expenses, q.expenses), net: change(p.net, q.net) },
          cash: { total: accounts.reduce((s, a) => s + BigInt(a.balance), 0n), byKind, accounts: accounts.length, rows: accounts },
          owed: { total: arrears.total + invoices.total, tenants: arrears.total, customers: invoices.total, overdue: arrears.tenants + invoices.count },
        },
        units,
        requisitions: Object.entries(labels).map(([id, label]) => {
          const g = groups.find((x) => x.id === id);
          return { id, label, count: g?.count ?? 0, amount: BigInt(g?.amount ?? 0) };
        }),
        taxes,
        alerts: await this.alerts(tx, today, arrears, stock.low),
      };
    });
  }

  private async alerts(tx: Tx, today: string, arrears: { total: bigint; tenants: number }, low: number) {
    const out: { id: string; tone: 'danger' | 'warning' | 'info'; title: string; href: string }[] = [];
    const [y, m] = today.split('-').map(Number);
    const prev = m === 1 ? `${y - 1}-12` : `${y}-${String(m - 1).padStart(2, '0')}`;
    const [row] = await this.db.rows<{ expiring: string; open: string; unlocked: string }>(
      tx,
      sql`select (select count(*) from compliance.contracts where status = 'active' and "end" between ${today} and ${addDays(today, 30)}) as expiring,
                 (select count(*) from finance.reconciliations where period = ${prev} and status <> 'reconciled') as open,
                 (select count(*) from finance.month_closes where period = ${prev} and status <> 'locked') as unlocked`,
    );
    if (Number(row.expiring)) out.push({ id: 'contracts', tone: 'warning', title: `${row.expiring} contracts expire within 30 days`, href: '/contracts?status=expiring' });
    if (arrears.tenants) out.push({ id: 'arrears', tone: 'danger', title: `${arrears.tenants} tenants overdue on rent · ${(Number(arrears.total) / 1e6).toFixed(1)}M RWF`, href: '/real-estate/rent?status=overdue' });
    if (low) out.push({ id: 'stock', tone: 'warning', title: `${low} products below minimum stock`, href: '/ecommerce/inventory?stock=low' });
    if (Number(row.open)) out.push({ id: 'recon', tone: 'info', title: `Bank reconciliation for ${prev} not finished (${row.open} accounts)`, href: '/finance/reconciliation' });
    if (Number(row.unlocked)) out.push({ id: 'close', tone: 'info', title: `Month-end close for ${prev} isn't locked`, href: `/finance/close/${prev}` });
    return out;
  }

  series(user: SessionUser, anchor: string, months: number) {
    assertCan(user, 'reports', 'view');
    this.assertCompanyWide(user);
    const [y, m] = anchor.split('-').map(Number);
    const periods = Array.from({ length: months }, (_, i) => {
      const t = y * 12 + (m - 1) - (months - 1 - i);
      return `${Math.floor(t / 12)}-${String((t % 12) + 1).padStart(2, '0')}`;
    });
    const end = new Date(Date.UTC(y, m, 0)).toISOString().slice(0, 10);
    return this.tx.withTx(async (tx) => {
      const rows = await this.db.monthly(tx, `${periods[0]}-01`, end);
      return {
        items: periods.map((period) => {
          const row = rows.find((x) => x.period === period);
          const income = BigInt(row?.income ?? 0);
          const expenses = BigInt(row?.expenses ?? 0);
          return { period, income, expenses, net: income - expenses, profit: income - expenses };
        }),
      };
    });
  }

  private assertCompanyWide(user: SessionUser) {
    if (user.role === 'department-manager' || user.role === 'department-staff' || user.role === 'door-staff') {
      throw new AppError('forbidden', 'The company overview is not available for your role.');
    }
  }
}
