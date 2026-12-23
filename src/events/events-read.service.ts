import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gte, ilike, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import {
  approvals,
  auditEvents,
  bills,
  checkIns,
  contracts,
  documentLinks,
  documents,
  events,
  eventTasks,
  tickets,
  ticketSales,
  ticketTypes,
  users,
} from '../database/schema/index.js';
import { addDays, at, kigaliDate } from '../domain/dates.js';
import { Clock } from '../shared/clock.js';
import { keyset, like } from '../real-estate/keyset.js';
import { csv } from '../shared/pagination.js';
import { clean, EventsRepository, eventView, type EventRow } from './events.repository.js';
import { alert, channelBreakdown, closeChecklist, dailyTicketSales, eventCosts, eventMoney, salesPace, splitVat, summary, type Snapshot } from './events.rules.js';
import { EventsService } from './events.service.js';
import type * as s from './events.schemas.js';

const dayStart = (d: string) => new Date(at(d, '00:00'));
const dayEnd = (d: string) => new Date(at(d, '23:59:59'));
const monthName = new Intl.DateTimeFormat('en-GB', { month: 'long', year: 'numeric', timeZone: 'UTC' });

export function periodRange(date: string, grain: 'month' | 'quarter' | 'year') {
  const [y, m] = date.split('-').map(Number);
  const start = grain === 'month' ? m : grain === 'quarter' ? Math.floor((m - 1) / 3) * 3 + 1 : 1;
  const months = grain === 'month' ? 1 : grain === 'quarter' ? 3 : 12;
  const from = `${y}-${String(start).padStart(2, '0')}-01`;
  const to = new Date(Date.UTC(y, start - 1 + months, 0)).toISOString().slice(0, 10);
  const label = grain === 'year' ? String(y) : grain === 'quarter' ? `Q${Math.ceil(start / 3)} ${y}` : monthName.format(new Date(`${from}T12:00:00Z`));
  return { from, to, label };
}

@Injectable()
export class EventsReadService {
  constructor(
    private readonly tx: TxService,
    private readonly repo: EventsRepository,
    private readonly events: EventsService,
    private readonly clock: Clock,
  ) {}

  private card(ev: EventRow, snapshot: Snapshot) {
    const sm = summary(ev, snapshot);
    return { event: eventView(ev), summary: sm, alert: alert(ev, snapshot, this.clock.today(), sm) };
  }

  private pendingContracts(tx: Tx) {
    return tx
      .select({ id: contracts.id, ref: contracts.ref, title: contracts.title, parties: contracts.parties })
      .from(contracts)
      .where(and(eq(contracts.departmentId, 'events'), eq(contracts.status, 'pending-approval')));
  }

  list(q: z.output<typeof s.listQuery> & { cursor?: string; limit: number; sort?: string }) {
    return this.tx.withTx(async (tx) => {
      const now = this.clock.now();
      const today = this.clock.today();
      const paid = (col: 'qty' | 'total') => sql`coalesce((select sum(s.${sql.raw(col)}) from events.ticket_sales s where s.event_id = ${events.id} and s.status = 'paid'), 0)`;
      const sold = paid('qty');
      const revenue = paid('total');
      const profit = sql`(${revenue} + coalesce((select sum((o->>'amount')::bigint) from jsonb_array_elements(coalesce(${events.otherIncome}, '[]'::jsonb)) o), 0)
        - coalesce((select sum(b.net) from finance.bills b where b.source_type = 'event' and b.source_id = ${events.id} and b.status not in ('void', 'draft')), 0))`;
      // The SQL twin of the slow-sales branch of `alert()`.
      const start = sql`(select min(t.sales_start) from events.ticket_types t where t.event_id = ${events.id})`;
      const elapsed = sql`least(1, greatest(0, (${today}::date - ${start})::numeric / greatest(1, (${events.startsAt} at time zone 'Africa/Kigali')::date - ${start})))`;
      const slow = sql`coalesce(${events.status} = 'on-sale' and ${sold} < ${events.capacity} and ${elapsed} > 0.3 and ${sold} < ${elapsed} * ${events.capacity} * 0.6, false)`;
      const inTab = (tab: string): SQL =>
        tab === 'all'
          ? sql`true`
          : tab === 'upcoming'
            ? sql`(${events.status} in ('on-sale', 'postponed') and ${events.endsAt} >= ${now.toISOString()}::timestamptz)`
            : tab === 'completed'
              ? sql`${events.status} in ('completed', 'closed')`
              : sql`${events.status} = ${tab}`;
      const types = csv(q.type) as EventRow['type'][] | undefined;
      const venues = csv(q.venue);
      const needle = q.q ? like(q.q) : undefined;
      const live = isNull(events.deletedAt);
      const base = and(
        live,
        needle ? sql`(${events.name} || ' ' || ${events.venue}) ilike ${needle}` : undefined,
        types ? sql`${events.type}::text in (${sql.join(types.map((t) => sql`${t}`), sql`, `)})` : undefined,
        venues ? inArray(events.venue, venues) : undefined,
        q.status ? eq(events.status, q.status) : undefined,
        q.from ? gte(events.startsAt, dayStart(q.from)) : undefined,
        q.to ? lte(events.startsAt, dayEnd(q.to)) : undefined,
        q.alert === 'below_target' ? slow : undefined,
      );
      const k = keyset(
        q,
        {
          date: events.startsAt,
          event: events.name,
          venue: events.venue,
          type: sql`${events.type}::text`,
          sold: sql`(${sold}::numeric / greatest(1, ${events.capacity}))`,
          revenue,
          profit,
          status: sql`${events.status}::text`,
        },
        'date',
        events.id,
      );
      const found = await tx.select({ row: events, id: events.id, key: k.key }).from(events).where(and(base, inTab(q.tab), k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const page = k.page(found, q.limit);
      const snapshot = await this.repo.snapshot(
        tx,
        page.items.map((r) => r.id),
      );
      const pending = await this.pendingContracts(tx);
      const items = page.items.map(({ row: ev }) => ({
        ...this.card(ev, snapshot),
        ticketTypes: snapshot.types.filter((t) => t.eventId === ev.id),
        contractPending: pending.some((c) => (c.parties as { link?: { type: string; id: string } }[]).some((p) => p.link?.type === 'event' && p.link.id === ev.id)),
      }));
      // Counts and totals come with the first page only.
      if (q.cursor) return { nextCursor: page.nextCursor, items };
      const count = (filter: SQL) => sql<number>`count(*) filter (where ${filter})`.mapWith(Number);
      const tabs = ['all', 'upcoming', 'planning', 'completed', 'postponed', 'cancelled'] as const;
      const [counts] = await tx
        .select(Object.fromEntries(tabs.map((t) => [t, count(inTab(t))])) as Record<(typeof tabs)[number], ReturnType<typeof count>>)
        .from(events)
        .where(base);
      const upcoming = inTab('upcoming');
      const total = (expr: SQL) => sql<string>`coalesce(sum(${expr}) filter (where ${upcoming}), 0)`;
      const [all] = await tx
        .select({
          events: sql<number>`count(*)`.mapWith(Number),
          onSale: count(sql`${events.status} = 'on-sale' and ${events.endsAt} >= ${now.toISOString()}::timestamptz`),
          upcoming: count(upcoming),
          planning: count(inTab('planning')),
          completedThisYear: count(sql`${inTab('completed')} and to_char(${events.startsAt} at time zone 'UTC', 'YYYY') = ${today.slice(0, 4)}`),
          sold: total(sold),
          capacity: total(sql`${events.capacity}`),
          revenue: total(revenue),
          belowTarget: count(slow),
        })
        .from(events)
        .where(live);
      const names = await tx.selectDistinct({ venue: events.venue }).from(events).where(live).orderBy(events.venue);
      return {
        nextCursor: page.nextCursor,
        total: counts![q.tab],
        items,
        counts,
        summary: { ...all!, sold: Number(all!.sold), capacity: Number(all!.capacity), revenue: BigInt(all!.revenue), venues: names.map((n) => n.venue) },
      };
    });
  }

  get(slug: string) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const snapshot = await this.repo.snapshot(tx, [ev.id]);
      const tasks = await tx.select().from(eventTasks).where(eq(eventTasks.eventId, ev.id)).orderBy(asc(eventTasks.due));
      const names = await this.repo.names(tx, [ev.organizerId, ...ev.team]);
      const eventBills = await tx
        .select()
        .from(bills)
        .where(and(eq(bills.sourceType, 'event'), eq(bills.sourceId, ev.id)));
      const docs = await tx
        .selectDistinct({ id: documents.id, name: documents.name, folder: documents.folder, mime: documents.mime, sizeBytes: documents.sizeBytes, uploadedAt: documents.uploadedAt, version: documents.docVersion })
        .from(documents)
        .innerJoin(documentLinks, eq(documentLinks.documentId, documents.id))
        .where(and(eq(documents.confidential, false), inArray(documentLinks.entityId, [ev.id, ...eventBills.map((b) => b.id)])))
        .orderBy(desc(documents.uploadedAt));
      const refunds = await tx
        .select({ id: approvals.id, saleId: approvals.subjectId, amount: approvals.amount, status: approvals.status })
        .from(approvals)
        .innerJoin(ticketSales, eq(ticketSales.id, approvals.subjectId))
        .where(and(eq(approvals.subjectType, 'refund'), eq(ticketSales.eventId, ev.id)));
      return {
        ...this.card(ev, snapshot),
        ticketTypes: snapshot.types,
        budget: snapshot.budget,
        money: eventMoney(ev, snapshot, this.clock.today()),
        pace: salesPace(ev, snapshot, this.clock.today()),
        tasks: tasks.map(clean),
        team: ev.team.map((id) => ({ id, name: names.get(id) })),
        organizer: names.get(ev.organizerId),
        documents: docs,
        bills: eventBills.map(clean),
        refundApprovals: refunds,
      };
    });
  }

  sales(slug: string, q: z.output<typeof s.salesQuery>) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const k = keyset(q, { soldAt: ticketSales.soldAt, total: ticketSales.total, qty: ticketSales.qty, buyer: ticketSales.buyerName, ref: ticketSales.ref }, '-soldAt', ticketSales.id);
      const needle = q.q ? like(q.q) : undefined;
      const [channels, statuses] = [csv(q.channel), csv(q.status)];
      const where = and(
        eq(ticketSales.eventId, ev.id),
        channels ? sql`${ticketSales.channel}::text in (${sql.join(channels.map((c) => sql`${c}`), sql`, `)})` : undefined,
        statuses ? sql`${ticketSales.status}::text in (${sql.join(statuses.map((c) => sql`${c}`), sql`, `)})` : undefined,
        needle ? or(ilike(ticketSales.buyerName, needle), ilike(ticketSales.ref, needle), ilike(ticketSales.orderRef, needle), ilike(ticketSales.reference, needle), ilike(ticketSales.buyerPhone, needle)) : undefined,
      );
      const rows = await tx
        .select({ id: ticketSales.id, key: k.key, sale: ticketSales, ticketType: ticketTypes, seller: users.name })
        .from(ticketSales)
        .innerJoin(ticketTypes, eq(ticketTypes.id, ticketSales.ticketTypeId))
        .leftJoin(users, eq(users.id, ticketSales.sellerId))
        .where(
          and(
            where,
            k.after,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(q.limit + 1);
      const page = k.page(rows, q.limit);
      const items = page.items.map((r) => ({ sale: clean(r.sale), ticketType: clean(r.ticketType), seller: r.seller }));
      if (q.cursor) return { ...page, items };
      const [totals] = await tx
        .select({ total: sql<number>`count(*)`.mapWith(Number), paid: sql<string>`coalesce(sum(${ticketSales.total}) filter (where ${ticketSales.status} = 'paid'), 0)` })
        .from(ticketSales)
        .where(where);
      return { ...page, total: totals!.total, paidTotal: BigInt(totals!.paid), items };
    });
  }

  attendees(slug: string, q: z.output<typeof s.attendeesQuery>) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      // Newest first by default: ids are time-ordered.
      const k = keyset(q, { issued: tickets.id, holder: tickets.holder, code: tickets.code }, '-issued', tickets.id);
      const needle = q.q ? like(q.q) : undefined;
      // The status the screen shows: a check-in wins, then an unpaid order, then the ticket's own.
      const state = sql`case when ${checkIns.id} is not null or ${tickets.status}::text = 'used' then 'in' when ${ticketSales.status}::text = 'pending' then 'unpaid' when ${tickets.status}::text = 'valid' then 'not-in' else ${tickets.status}::text end`;
      const states = csv(q.state);
      const where = and(
        eq(tickets.eventId, ev.id),
        q.status ? eq(tickets.status, q.status) : undefined,
        q.ticketTypeId ? eq(tickets.ticketTypeId, q.ticketTypeId) : undefined,
        states ? sql`(${state}) in (${sql.join(states.map((x) => sql`${x}`), sql`, `)})` : undefined,
        needle ? or(ilike(tickets.holder, needle), ilike(tickets.code, needle), ilike(ticketSales.buyerPhone, needle)) : undefined,
      );
      const rows = await tx
        .select({
          id: tickets.id,
          key: k.key,
          code: tickets.code,
          holder: tickets.holder,
          status: tickets.status,
          ticketType: ticketTypes.name,
          orderRef: ticketSales.orderRef,
          saleStatus: ticketSales.status,
          buyerPhone: ticketSales.buyerPhone,
          checkedInAt: checkIns.at,
          gate: checkIns.gate,
        })
        .from(tickets)
        .innerJoin(ticketSales, eq(ticketSales.id, tickets.saleId))
        .innerJoin(ticketTypes, eq(ticketTypes.id, tickets.ticketTypeId))
        .leftJoin(checkIns, and(eq(checkIns.ticketId, tickets.id), eq(checkIns.conflict, false)))
        .where(and(where, k.after))
        .orderBy(...k.orderBy)
        .limit(q.limit + 1);
      const page = k.page(rows, q.limit);
      const count = (filter?: SQL) =>
        tx
          .select({ total: sql<number>`count(*)`.mapWith(Number), checkedIn: sql<number>`count(${checkIns.id})`.mapWith(Number) })
          .from(tickets)
          .innerJoin(ticketSales, eq(ticketSales.id, tickets.saleId))
          .leftJoin(checkIns, and(eq(checkIns.ticketId, tickets.id), eq(checkIns.conflict, false)))
          .where(filter);
      const items = page.items.map(({ key: _, ...r }) => r);
      if (q.cursor) return { ...page, items };
      const [matching] = await count(where);
      const [whole] = await count(eq(tickets.eventId, ev.id));
      return { ...page, total: matching!.total, checkedIn: whole!.checkedIn, items };
    });
  }

  /** Events-department bills not yet tied to any event (or other source). */
  linkableBills(q: z.output<typeof s.linkableBillsQuery>) {
    return this.tx.withTx(async (tx) => {
      const k = keyset(q, { billDate: bills.billDate, supplier: bills.supplierName, net: bills.net }, '-billDate', bills.id);
      const needle = q.q ? like(q.q) : undefined;
      const rows = await tx
        .select({ id: bills.id, key: k.key, ref: bills.ref, supplierName: bills.supplierName, description: bills.description, net: bills.net, billDate: bills.billDate, status: bills.status })
        .from(bills)
        .where(
          and(
            eq(bills.departmentId, 'events'),
            isNull(bills.sourceType),
            ne(bills.status, 'void'),
            needle ? or(ilike(bills.ref, needle), ilike(bills.supplierName, needle), ilike(bills.description, needle)) : undefined,
            k.after,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(q.limit + 1);
      const page = k.page(rows, q.limit);
      return { ...page, items: page.items.map(({ key: _, ...r }) => r) };
    });
  }

  history(slug: string) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const sales = await tx.select({ id: ticketSales.id }).from(ticketSales).where(eq(ticketSales.eventId, ev.id));
      const tasks = await tx.select({ id: eventTasks.id }).from(eventTasks).where(eq(eventTasks.eventId, ev.id));
      const rows = await tx
        .select({ id: auditEvents.id, at: auditEvents.at, action: auditEvents.action, summary: auditEvents.summary, reason: auditEvents.reason, actor: users.name })
        .from(auditEvents)
        .leftJoin(users, eq(users.id, auditEvents.actorId))
        .where(inArray(auditEvents.entityId, [ev.id, ...sales.map((x) => x.id), ...tasks.map((x) => x.id)]))
        .orderBy(desc(auditEvents.seq))
        // shortcut: latest 200 entries, paginate when an event's history outgrows one screen.
        .limit(200);
      return rows.map((r) => ({ ...r, actor: r.actor ?? 'System' }));
    });
  }

  /** The close report. */
  report(slug: string) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const snapshot = await this.repo.snapshot(tx, [ev.id]);
      const lessons = (ev.lessons as { id: string; authorId: string; text: string; at: string }[] | null) ?? [];
      const names = await this.repo.names(tx, [ev.organizerId, ev.closedBy, ...lessons.map((l) => l.authorId)]);
      const today = this.clock.today();
      const sm = summary(ev, snapshot);
      return {
        event: eventView(ev),
        summary: sm,
        ticketTypes: snapshot.types,
        organizer: names.get(ev.organizerId),
        closedBy: ev.closedBy ? names.get(ev.closedBy) : undefined,
        money: eventMoney(ev, snapshot, today),
        checklist: closeChecklist(ev, snapshot, await this.events.requisitionStatuses(tx, ev.id), this.clock.now()),
        channels: channelBreakdown(snapshot.sales),
        pace: salesPace(ev, snapshot, today),
        lessons: lessons.map((l) => ({ ...l, author: names.get(l.authorId) ?? 'Someone' })),
        vat: splitVat(sm.revenue).vat,
      };
    });
  }

  priceSuggestions(type: EventRow['type']) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .selectDistinct({ price: ticketTypes.price })
        .from(ticketTypes)
        .innerJoin(events, eq(events.id, ticketTypes.eventId))
        .where(and(eq(events.type, type), isNull(events.deletedAt), sql`${ticketTypes.price} > 0`))
        .orderBy(asc(ticketTypes.price))
        .limit(4);
      return rows.length ? rows.map((r) => r.price) : [5_000n, 10_000n, 15_000n, 20_000n];
    });
  }

  overview(date: string, grain: 'month' | 'quarter' | 'year') {
    const { from, to, label } = periodRange(date, grain);
    const span = Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000) + 1;
    const prev = { from: addDays(from, -span), to: addDays(from, -1) };
    return this.tx.withTx(async (tx) => {
      const today = this.clock.today();
      const now = this.clock.now();
      // Only the events the screen shows: the period's, anything needing action, the next five and the last one.
      const live = isNull(events.deletedAt);
      const startDay = sql`(${events.startsAt} at time zone 'Africa/Kigali')::date`;
      const current = await tx
        .select()
        .from(events)
        .where(and(live, or(inArray(events.status, ['on-sale', 'completed']), sql`${startDay} between ${from}::date and ${to}::date`)));
      const next = await tx
        .select()
        .from(events)
        .where(and(live, gte(events.startsAt, now), inArray(events.status, ['on-sale', 'planning', 'postponed'])))
        .orderBy(asc(events.startsAt))
        .limit(5);
      const ended = await tx
        .select()
        .from(events)
        .where(and(live, lte(events.endsAt, now), ne(events.status, 'cancelled')))
        .orderBy(desc(events.startsAt))
        .limit(1);
      const all = [...new Map([...current, ...next, ...ended].map((e) => [e.id, e])).values()].sort((a, b) => a.startsAt.getTime() - b.startsAt.getTime());
      const snapshot = await this.repo.snapshot(
        tx,
        all.map((e) => e.id),
      );
      const within = (d: string, r: { from: string; to: string }) => d >= r.from && d <= r.to;
      // Ticket sales of any event, by the day they were sold.
      const soldDay = sql`(${ticketSales.soldAt} at time zone 'Africa/Kigali')::date`;
      const period = await this.repo.sales(
        tx,
        and(sql`${soldDay} between ${prev.from}::date and ${to}::date`, sql`exists (select 1 from events.events e where e.id = ${ticketSales.eventId} and e.deleted_at is null)`),
      );
      const typeIds = [...new Set(period.map((x) => x.ticketTypeId))];
      const types = typeIds.length ? await tx.select().from(ticketTypes).where(inArray(ticketTypes.id, typeIds)) : [];
      const paidIn = (r: { from: string; to: string }) => period.filter((x) => x.status === 'paid' && within(kigaliDate(x.soldAt), r));
      const sales = paidIn({ from, to });
      const total = (xs: { total: bigint }[]) => xs.reduce((n, x) => n + x.total, 0n);
      const rows = all
        .filter((e) => e.status !== 'cancelled' && within(kigaliDate(e.startsAt), { from, to }))
        .map((e) => ({
          ...this.card(e, snapshot),
          money: eventMoney(e, snapshot, today),
          missingReceipts: eventCosts(e.id, snapshot).reduce((n, c) => n + c.missingReceipts.length, 0),
        }));
      const cats = new Map<string, { label: string; budget: bigint; actual: bigint }>();
      for (const c of rows.flatMap((r) => r.money.costs)) {
        const x = cats.get(c.category) ?? { label: c.label, budget: 0n, actual: 0n };
        cats.set(c.category, { label: x.label, budget: x.budget + c.budget, actual: x.actual + c.actual });
      }
      let series = dailyTicketSales({ sales: period, types }, from, to < today ? to : today);
      // Quarter and year: weekly buckets keep the chart readable.
      if (grain !== 'month') {
        const days = series;
        series = [];
        for (let i = 0; i < days.length; i += 7)
          series.push(
            days.slice(i, i + 7).reduce((a, d) => ({
              date: a.date,
              vip: a.vip + d.vip,
              regular: a.regular + d.regular,
              early: a.early + d.early,
              amount: a.amount + d.amount,
              total: a.total + d.total,
            })),
          );
      }
      const available = rows.reduce((n, r) => n + r.summary.capacity, 0);
      const last = all.filter((e) => e.endsAt <= now && e.status !== 'cancelled').at(-1);
      const lastSummary = last && summary(last, snapshot);

      const actions: { id: string; kind: 'slow' | 'contract' | 'approval' | 'receipt' | 'close'; text: string; href: string; verb: string; billId?: string }[] = [];
      for (const e of all) {
        const a = alert(e, snapshot, today);
        if (a?.kind === 'slow-sales') actions.push({ id: `slow-${e.id}`, kind: 'slow', text: `${e.name} sales are ${a.text}`, href: `/events/${e.slug}/sales`, verb: 'Boost' });
        if (e.status !== 'completed') continue;
        actions.push({ id: `close-${e.id}`, kind: 'close', text: `${e.name} ended — close it to lock the figures`, href: `/events/${e.slug}/report`, verb: 'Close' });
        const [miss] = eventCosts(e.id, snapshot).flatMap((c) => c.missingReceipts);
        if (miss) actions.push({ id: `rcpt-${e.id}`, kind: 'receipt', text: `Receipt missing for ${e.name} · ${miss.vendor}`, href: `/events/${e.slug}/report`, verb: 'Remind', billId: miss.billId });
      }
      for (const c of await this.pendingContracts(tx))
        actions.push({ id: `ctr-${c.id}`, kind: 'contract', text: `${c.title} awaiting approval`, href: `/contracts/${c.ref}`, verb: 'View' });
      const [open] = await tx
        .select({ count: sql<number>`count(*)`.mapWith(Number), amount: sql<string>`coalesce(sum(${approvals.amount}), 0)` })
        .from(approvals)
        .where(and(eq(approvals.departmentId, 'events'), eq(approvals.status, 'pending')));
      if (open!.count)
        actions.push({
          id: 'approvals',
          kind: 'approval',
          text: `${open!.count} event approval${open!.count === 1 ? '' : 's'} waiting · ${BigInt(open!.amount).toLocaleString('en-US')} RWF`,
          href: '/approvals?module=events',
          verb: 'Approve',
        });

      return {
        label,
        from,
        to,
        kpis: {
          revenue: total(sales),
          prevRevenue: total(paidIn(prev)),
          revenueTrend: series.map((d) => d.amount),
          tickets: sales.reduce((n, x) => n + x.qty, 0),
          available,
          soldForEvents: rows.reduce((n, r) => n + r.summary.sold, 0),
          cost: rows.reduce((n, r) => n + r.summary.cost, 0n),
          budget: rows.reduce((n, r) => n + r.summary.budget, 0n),
          net: rows.reduce((n, r) => n + r.money.totalIncome - r.money.spent, 0n),
          netTrend: series.map((d) => d.amount),
          lastEvent: last && lastSummary ? { event: eventView(last), rate: lastSummary.checkInRate, checkedIn: lastSummary.checkedIn, sold: lastSummary.sold } : undefined,
        },
        series,
        target: available ? Math.round(available / Math.max(1, series.length)) : 0,
        upcoming: all
          .filter((e) => e.startsAt >= now && ['on-sale', 'planning', 'postponed'].includes(e.status))
          .slice(0, 5)
          .map((e) => this.card(e, snapshot)),
        rows,
        budgetLines: [...cats.values()],
        actions,
        channels: channelBreakdown(sales),
      };
    });
  }
}
