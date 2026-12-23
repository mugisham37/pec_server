import { OutboxService } from '../shared/outbox/outbox.service.js';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { approvals, bills, documents, eventBudgetLines, events, eventTasks, ticketSales, ticketTypes, users, venues } from '../database/schema/index.js';
import { at, kigaliDate, addDays } from '../domain/dates.js';
import { checkVersion } from '../finance/finance.shared.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { SearchService } from '../shared/search/search.service.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { assertEvents, assertOpen } from './context.js';
import { clean, EventsRepository, eventView, type EventRow } from './events.repository.js';
import { closeChecklist, eventMoney, needsCloseReason, otherIncomeOf, slugFor, summary } from './events.rules.js';
import type { Basics } from './events.schemas.js';
import type * as s from './events.schemas.js';
import type { z } from 'zod';
import { syncWorkItem } from '../work/work-sync.js';

const UNDO_MS = 15 * 60_000;
type Setup = {
  [K in keyof typeof s.setupSteps]: z.output<(typeof s.setupSteps)[K]>;
};

/** Event setup, lifecycle, venues, tasks and close. Money lives in BoxOfficeService. */
@Injectable()
export class EventsService {
  constructor(
    private readonly tx: TxService,
    private readonly repo: EventsRepository,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly numbering: NumberingService,
    private readonly search: SearchService,
    private readonly notify: NotifyService,
    private readonly storage: StorageService,
    private readonly outbox: OutboxService,
  ) {}

  private log(action: 'create' | 'update' | 'delete', ev: { id: string; name: string }, summaryText: string, extra: { diff?: Record<string, [unknown, unknown]>; reason?: string } = {}) {
    return this.audit.record({ action, entity: 'event', entityId: ev.id, entityRef: ev.name, summary: summaryText, module: 'events', ...extra });
  }

  private index(tx: Tx, ev: EventRow) {
    return this.search.index(tx, {
      entityType: 'event',
      entityId: ev.id,
      title: ev.name,
      body: `${ev.ref ?? ''} ${ev.venue} ${ev.description}`,
      href: `/events/${ev.slug}`,
      module: 'events',
      departmentId: 'events',
    });
  }

  /** Bumps the version; a stale If-Match is refused. The caller holds the row lock. */
  private async patch(tx: Tx, ev: EventRow, set: Partial<typeof events.$inferInsert>, ifMatch?: number): Promise<EventRow> {
    if (ifMatch !== undefined && ifMatch !== ev.version) throw new AppError('conflict', 'Someone else changed this event. Reload it.');
    const [row] = await tx
      .update(events)
      .set({ ...set, version: ev.version + 1 })
      .where(eq(events.id, ev.id))
      .returning();
    return row;
  }

  private async venueFor(tx: Tx, name: string, capacity: number) {
    const [venue] = await tx.select().from(venues).where(sql`lower(${venues.name}) = lower(${name})`);
    if (venue?.capacity && capacity > venue.capacity) throw new AppError('invalid', `${venue.name} holds ${venue.capacity} people at most.`);
    return venue;
  }

  private times(b: { date: string; time: string; endTime: string }) {
    const startsAt = new Date(at(b.date, b.time));
    let endsAt = new Date(at(b.date, b.endTime));
    // Past midnight.
    if (endsAt <= startsAt) endsAt = new Date(at(addDays(b.date, 1), b.endTime));
    return { startsAt, endsAt };
  }

  private async newSlug(tx: Tx, name: string) {
    const taken = await tx.select({ slug: events.slug }).from(events);
    return slugFor(
      name,
      taken.map((e) => e.slug),
    );
  }

  create(user: SessionUser, b: Basics) {
    assertEvents(user, 'create');
    if (b.date < this.clock.today()) throw new AppError('invalid', 'Pick today or a later date.');
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const venue = await this.venueFor(tx, b.venue, b.capacity);
      const [ev] = await tx
        .insert(events)
        .values({
          companyId,
          createdBy: user.userId,
          slug: await this.newSlug(tx, b.name),
          ref: await this.numbering.next(tx, companyId, 'event'),
          name: b.name,
          type: b.type,
          description: b.description ?? '',
          venue: venue?.name ?? b.venue,
          venueId: venue?.id,
          ...this.times(b),
          organizerId: user.userId,
          team: [user.userId],
          capacity: b.capacity,
          expectedAttendance: Math.max(1, Math.round(b.capacity * 0.85)),
          gates: venue?.gates?.length ? venue.gates : ['Gate 1', 'Gate 2'],
          checkout: { collectPhone: true, refundsUntilHours: 48, comps: 30, showRemaining: false },
        })
        .returning();
      await this.index(tx, ev);
      await this.log('create', ev, `Created draft event ${ev.name}`);
      return eventView(ev);
    });
  }

  saveSetup<K extends keyof Setup>(user: SessionUser, slug: string, step: K, body: Setup[K], ifMatch?: number) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      assertOpen(ev);
      if (ev.status === 'cancelled') throw new AppError('conflict', 'This event is cancelled.');
      let set: Partial<typeof events.$inferInsert> = {};
      if (step === 'basics') {
        const b = body as Setup['basics'];
        const venue = await this.venueFor(tx, b.venue, b.capacity);
        set = {
          name: b.name,
          type: b.type,
          venue: venue?.name ?? b.venue,
          venueId: venue?.id ?? null,
          capacity: b.capacity,
          description: b.description ?? ev.description,
          ...this.times(b),
        };
        if (ev.status !== 'planning') await this.assertFits(tx, ev.id, b.capacity);
      } else if (step === 'checkout') set = { checkout: body as Setup['checkout'] };
      else if (step === 'categories') {
        await this.saveCategories(tx, ev, body as Setup['categories']);
        if (ev.status !== 'planning') await this.assertFits(tx, ev.id, ev.capacity);
      } else if (step === 'budget') {
        await tx.delete(eventBudgetLines).where(eq(eventBudgetLines.eventId, ev.id));
        const lines = Object.entries((body as Setup['budget']).budget).flatMap(([category, budgeted]) =>
          budgeted ? [{ companyId: ev.companyId, createdBy: user.userId, eventId: ev.id, category: category as never, budgeted }] : [],
        );
        if (lines.length) await tx.insert(eventBudgetLines).values(lines);
      } else {
        const before = otherIncomeOf(ev);
        const income = (body as Setup['income']).income.map((line) => {
          const was = before.find((o) => o.id === line.id);
          return was?.received ? was : { ...line, id: was?.id ?? uuidv7(), amount: line.amount.toString(), received: false };
        });
        // Money already booked stays on the event.
        set = { otherIncome: [...income, ...before.filter((o) => o.received && !income.some((i) => i.id === o.id))] };
      }
      const next = await this.patch(tx, ev, set, ifMatch);
      await this.index(tx, next);
      await this.log('update', next, `Saved ${step} of ${next.name}`);
      return eventView(next);
    });
  }

  private async assertFits(tx: Tx, eventId: string, capacity: number) {
    const types = await tx.select().from(ticketTypes).where(eq(ticketTypes.eventId, eventId));
    const planned = types.reduce((n, t) => n + t.quantity, 0);
    if (planned > capacity) throw new AppError('invalid', `Total tickets (${planned}) exceed venue capacity (${capacity}).`);
    return types.length;
  }

  private async saveCategories(tx: Tx, ev: EventRow, body: Setup['categories']) {
    const existing = await tx.select().from(ticketTypes).where(eq(ticketTypes.eventId, ev.id));
    const sales = await tx.select().from(ticketSales).where(eq(ticketSales.eventId, ev.id));
    const taken = (id: string) => sales.filter((x) => x.ticketTypeId === id && x.status !== 'refunded').reduce((n, x) => n + x.qty, 0);
    const keep = new Set(body.categories.map((c) => c.id));
    for (const t of existing.filter((t) => !keep.has(t.id))) {
      // Refunded sales still point at their category.
      if (sales.some((x) => x.ticketTypeId === t.id)) throw new AppError('conflict', `${t.name} has tickets sold and can't be removed. Pause its sales instead.`);
      await tx.delete(ticketTypes).where(eq(ticketTypes.id, t.id));
    }
    for (const [sort, c] of body.categories.entries()) {
      const { id, price, ...fields } = c;
      if (c.salesEnd < c.salesStart) throw new AppError('invalid', `${c.name}: sales end before they start.`);
      const values = {
        ...fields,
        price: body.free ? 0n : price,
        sort,
        perks: c.perks || null,
        description: c.description || null,
        maxPerOrder: c.maxPerOrder ?? null,
        inviteOnly: c.inviteOnly ?? false,
        gate: c.gate || null,
      };
      if (id) {
        const was = existing.find((t) => t.id === id);
        if (!was) throw new AppError('not-found', 'Ticket category not found.');
        if (c.quantity < taken(id)) throw new AppError('conflict', `${c.name} already sold ${taken(id)}; the quantity can't be lower.`);
        await tx
          .update(ticketTypes)
          .set({ ...values, version: was.version + 1 })
          .where(eq(ticketTypes.id, id));
      } else await tx.insert(ticketTypes).values({ ...values, companyId: ev.companyId, eventId: ev.id });
    }
  }

  publish(user: SessionUser, slug: string, ifMatch?: number) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      if (ev.status !== 'planning' && ev.status !== 'postponed') throw new AppError('conflict', `${ev.name} can't be published from ${ev.status}.`);
      if (!(await this.assertFits(tx, ev.id, ev.capacity))) throw new AppError('invalid', 'Add at least one ticket category before publishing.');
      const next = await this.patch(tx, ev, { status: 'on-sale' }, ifMatch);
      await this.log('update', next, `Published ${next.name}; tickets on sale`, { diff: { status: [ev.status, 'on-sale'] } });
      return eventView(next);
    });
  }

  discard(user: SessionUser, slug: string) {
    assertEvents(user, 'delete');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      const [sale] = await tx.select({ id: ticketSales.id }).from(ticketSales).where(eq(ticketSales.eventId, ev.id)).limit(1);
      if (ev.status !== 'planning' || sale) throw new AppError('conflict', 'Only drafts with no sales can be discarded.');
      await this.patch(tx, ev, { deletedAt: this.clock.now() });
      await this.search.remove(tx, 'event', ev.id);
      await this.log('delete', ev, `Discarded draft ${ev.name}`);
      return { restoreUntil: new Date(this.clock.now().getTime() + UNDO_MS) };
    });
  }

  restore(user: SessionUser, slug: string) {
    assertEvents(user, 'create');
    return this.tx.withTx(async (tx) => {
      const [ev] = await tx.select().from(events).where(eq(events.slug, slug)).for('update');
      if (!ev?.deletedAt) throw new AppError('not-found', 'Nothing to restore.');
      if (this.clock.now().getTime() - ev.deletedAt.getTime() > UNDO_MS) throw new AppError('conflict', 'The undo window has passed.');
      const next = await this.patch(tx, ev, { deletedAt: null });
      await this.index(tx, next);
      await this.log('create', next, `Restored draft ${next.name}`);
      return eventView(next);
    });
  }

  duplicate(user: SessionUser, slug: string, name: string, date: string) {
    assertEvents(user, 'create');
    const today = this.clock.today();
    if (date < today) throw new AppError('invalid', 'Pick today or a later date.');
    return this.tx.withTx(async (tx) => {
      const src = await this.repo.event(tx, { slug });
      const days = Math.round((Date.parse(date) - Date.parse(kigaliDate(src.startsAt))) / 86_400_000);
      const shift = (d: Date) => new Date(d.getTime() + days * 86_400_000);
      const [ev] = await tx
        .insert(events)
        .values({
          companyId: src.companyId,
          createdBy: user.userId,
          slug: await this.newSlug(tx, name),
          ref: await this.numbering.next(tx, src.companyId, 'event'),
          name,
          type: src.type,
          description: src.description,
          venue: src.venue,
          venueId: src.venueId,
          startsAt: shift(src.startsAt),
          endsAt: shift(src.endsAt),
          organizerId: src.organizerId,
          team: src.team,
          capacity: src.capacity,
          expectedAttendance: src.expectedAttendance,
          poster: src.poster,
          gates: src.gates,
          checkout: src.checkout,
        })
        .returning();
      const types = await tx.select().from(ticketTypes).where(eq(ticketTypes.eventId, src.id));
      if (types.length)
        await tx.insert(ticketTypes).values(
          types.map(({ id: _id, createdAt: _c, updatedAt: _u, version: _v, paused: _p, ...t }) => ({
            ...t,
            eventId: ev.id,
            salesStart: addDays(t.salesStart, days) < today ? today : addDays(t.salesStart, days),
            salesEnd: addDays(t.salesEnd, days),
          })),
        );
      const lines = await tx.select().from(eventBudgetLines).where(eq(eventBudgetLines.eventId, src.id));
      if (lines.length)
        await tx.insert(eventBudgetLines).values(lines.map((l) => ({ companyId: l.companyId, eventId: ev.id, category: l.category, budgeted: l.budgeted })));
      await this.index(tx, ev);
      await this.log('create', ev, `Duplicated ${src.name} as ${ev.name}`);
      return eventView(ev);
    });
  }

  postpone(user: SessionUser, slug: string, i: { date: string; time: string; reason: string }, ifMatch?: number) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      assertOpen(ev);
      if (ev.status === 'cancelled') throw new AppError('conflict', 'This event is cancelled.');
      if (i.date <= kigaliDate(ev.startsAt)) throw new AppError('invalid', 'Pick a date after the current one.');
      const startsAt = new Date(at(i.date, i.time));
      const next = await this.patch(
        tx,
        ev,
        {
          status: 'postponed',
          startsAt,
          endsAt: new Date(startsAt.getTime() + ev.endsAt.getTime() - ev.startsAt.getTime()),
          postponedFrom: ev.startsAt,
          doorsOpenedAt: null,
        },
        ifMatch,
      );
      await this.log('update', next, `Postponed to ${i.date} ${i.time}`, { reason: i.reason, diff: { startsAt: [ev.startsAt, startsAt] } });
      const sm = summary(next, await this.repo.snapshot(tx, [ev.id]));
      return { event: eventView(next), holders: sm.sold };
    });
  }

  close(user: SessionUser, slug: string, reason: string | undefined, ifMatch?: number) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      if (ev.status === 'closed') throw new AppError('conflict', 'This event is already closed.');
      const snapshot = await this.repo.snapshot(tx, [ev.id]);
      const blocked = closeChecklist(ev, snapshot, await this.requisitionStatuses(tx, ev.id), this.clock.now()).filter((i) => i.state === 'blocked');
      if (blocked.length) throw new AppError('conflict', `Couldn't close the event: ${blocked.map((i) => i.label.toLowerCase()).join(', ')}.`);
      const [refund] = await tx
        .select({ id: approvals.id })
        .from(approvals)
        .innerJoin(ticketSales, eq(ticketSales.id, approvals.subjectId))
        .where(and(eq(approvals.subjectType, 'refund'), eq(approvals.status, 'pending'), eq(ticketSales.eventId, ev.id)))
        .limit(1);
      if (refund) throw new AppError('conflict', "Couldn't close the event: refunds are waiting for approval.");
      const money = eventMoney(ev, snapshot, this.clock.today());
      if (needsCloseReason(money) && (reason?.length ?? 0) < 10) throw new AppError('invalid', 'Explain the loss or the overspend (at least 10 characters).');
      const next = await this.patch(tx, ev, { status: 'closed', closedAt: this.clock.now(), closedBy: user.userId, closeReason: reason || null }, ifMatch);
      // Partner settlement statements are drawn up by events/ops.
      await this.outbox.enqueue(tx, { type: 'events.closed', payload: { eventId: ev.id } });
      await this.log('update', next, `Closed ${next.name}; net ${money.net} RWF`, { reason, diff: { status: [ev.status, 'closed'] } });
      return { event: eventView(next), net: money.net };
    });
  }

  async requisitionStatuses(tx: Tx, eventId: string) {
    const { rows } = await tx.execute<{ status: string }>(sql`select status from operations.requisitions where link_type = 'event' and link_id = ${eventId}`);
    return rows.map((r) => r.status);
  }

  addLesson(user: SessionUser, slug: string, text: string) {
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      const lesson = { id: uuidv7(), authorId: user.userId, text, at: this.clock.now().toISOString() };
      await this.patch(tx, ev, { lessons: [...((ev.lessons as (typeof lesson)[] | null) ?? []), lesson] });
      await this.log('update', ev, `Added a lesson to ${ev.name}`);
      return lesson;
    });
  }

  /* ---------------------------------------------------------------- categories */

  private async category(tx: Tx, id: string) {
    const [type] = await tx.select().from(ticketTypes).where(eq(ticketTypes.id, id));
    if (!type) throw new AppError('not-found', 'Ticket category not found.');
    const ev = await this.repo.event(tx, { id: type.eventId }, true);
    assertOpen(ev);
    return { type, ev };
  }

  setPaused(user: SessionUser, id: string, paused: boolean, ifMatch?: number) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const { type, ev } = await this.category(tx, id);
      checkVersion(type.version, ifMatch);
      const [row] = await tx
        .update(ticketTypes)
        .set({ paused, version: type.version + 1 })
        .where(eq(ticketTypes.id, id))
        .returning();
      await this.log('update', ev, `${paused ? 'Paused' : 'Resumed'} ${type.name} sales`);
      return clean(row);
    });
  }

  addQuantity(user: SessionUser, id: string, extra: number, ifMatch?: number) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const { type, ev } = await this.category(tx, id);
      checkVersion(type.version, ifMatch);
      const [row] = await tx
        .update(ticketTypes)
        .set({ quantity: sql`${ticketTypes.quantity} + ${extra}`, version: sql`${ticketTypes.version} + 1` })
        .where(eq(ticketTypes.id, id))
        .returning();
      await this.assertFits(tx, ev.id, ev.capacity);
      await this.log('update', ev, `Added ${extra} ${type.name} tickets`, { diff: { quantity: [type.quantity, row.quantity] } });
      return clean(row);
    });
  }

  /* ---------------------------------------------------------------- venues */

  /** Saved venues plus names typed on events, with the largest capacity known for each. */
  venues() {
    return this.tx.withTx(async (tx) => {
      const saved = await tx.select().from(venues);
      const used = await tx
        .select({ name: events.venue, capacity: sql<number>`max(${events.capacity})::int` })
        .from(events)
        .where(isNull(events.deletedAt))
        .groupBy(events.venue);
      const known = new Set(saved.map((v) => v.name.toLowerCase()));
      return [
        ...saved.map(clean),
        ...used.filter((u) => !known.has(u.name.toLowerCase())).map((u) => ({ ...u, id: null })),
      ].sort((a, b) => a.name.localeCompare(b.name));
    });
  }

  createVenue(user: SessionUser, body: z.output<typeof s.venueSchema>) {
    assertEvents(user, 'create');
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const [venue] = await tx
        .insert(venues)
        .values({ ...body, companyId, createdBy: user.userId })
        .returning();
      await this.audit.record({ action: 'create', entity: 'venue', entityId: venue.id, entityRef: venue.name, module: 'events', after: body });
      return clean(venue);
    });
  }

  updateVenue(user: SessionUser, id: string, body: z.output<typeof s.venuePatch>, ifMatch?: number) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const [was] = await tx.select().from(venues).where(eq(venues.id, id)).for('update');
      if (!was) throw new AppError('not-found', 'Venue not found.');
      if (ifMatch !== undefined && ifMatch !== was.version) throw new AppError('conflict', 'Someone else changed this venue. Reload it.');
      const [venue] = await tx
        .update(venues)
        .set({ ...body, version: was.version + 1 })
        .where(eq(venues.id, id))
        .returning();
      await this.audit.record({ action: 'update', entity: 'venue', entityId: id, entityRef: venue.name, module: 'events', before: clean(was), after: clean(venue) });
      return clean(venue);
    });
  }

  deleteVenue(user: SessionUser, id: string) {
    assertEvents(user, 'delete');
    return this.tx.withTx(async (tx) => {
      const [used] = await tx.select({ id: events.id }).from(events).where(eq(events.venueId, id)).limit(1);
      if (used) throw new AppError('conflict', 'Events use this venue.');
      const [venue] = await tx.delete(venues).where(eq(venues.id, id)).returning();
      if (!venue) throw new AppError('not-found', 'Venue not found.');
      await this.audit.record({ action: 'delete', entity: 'venue', entityId: id, entityRef: venue.name, module: 'events' });
    });
  }

  /* ---------------------------------------------------------------- tasks */

  createTask(user: SessionUser, slug: string, body: z.output<typeof s.taskSchema>) {
    assertEvents(user, 'create');
    if (body.due < this.clock.today()) throw new AppError('invalid', 'Pick today or a later date.');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      assertOpen(ev);
      await this.activeUser(tx, body.assigneeId);
      const [task] = await tx
        .insert(eventTasks)
        .values({ ...body, companyId: ev.companyId, createdBy: user.userId, eventId: ev.id })
        .returning();
      await this.work(tx, task!);
      await this.audit.record({ action: 'create', entity: 'event-task', entityId: task.id, entityRef: task.title, module: 'events', summary: `Added task ${task.title} to ${ev.name}` });
      return clean(task);
    });
  }

  /** Who an event task can go to: the events department and the caller. */
  assignees(user: SessionUser) {
    return this.tx.withTx((tx) =>
      tx
        .select({ id: users.id, name: users.name, title: users.title })
        .from(users)
        .where(and(eq(users.status, 'active'), or(eq(users.departmentId, 'events'), eq(users.id, user.userId))))
        .orderBy(users.name),
    );
  }

  private async activeUser(tx: Tx, id: string) {
    const [u] = await tx.select({ id: users.id, name: users.name, status: users.status }).from(users).where(eq(users.id, id));
    if (u?.status !== 'active') throw new AppError('invalid', 'Pick someone on the team.');
    return u;
  }

  private async task(tx: Tx, id: string) {
    const [task] = await tx.select().from(eventTasks).where(eq(eventTasks.id, id)).for('update');
    if (!task) throw new AppError('not-found', 'Task not found.');
    assertOpen(await this.repo.event(tx, { id: task.eventId }));
    return task;
  }

  private async work(tx: Tx, task: typeof eventTasks.$inferSelect, cancelled = false) {
    const due = new Date(at(task.due, '23:59'));
    const workItemId = await syncWorkItem(tx, {
      companyId: task.companyId,
      createdBy: task.createdBy,
      type: 'event-task',
      entityType: 'event-task',
      entityId: task.id,
      departmentId: 'events',
      title: task.title,
      assigneeUserId: task.assigneeId,
      status: cancelled ? 'cancelled' : task.doneAt ? 'done' : 'assigned',
      dueAt: due,
      completedAt: task.doneAt,
    });
    if (task.workItemId !== workItemId) await tx.update(eventTasks).set({ workItemId }).where(eq(eventTasks.id, task.id));
  }

  /** Assignees tick their own; event editors any. */
  setTaskDone(user: SessionUser, id: string, done: boolean, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const task = await this.task(tx, id);
      if (task.assigneeId !== user.userId) assertEvents(user, 'edit');
      checkVersion(task.version, ifMatch);
      const [row] = await tx
        .update(eventTasks)
        .set({ doneAt: done ? this.clock.now() : null, version: task.version + 1 })
        .where(eq(eventTasks.id, id))
        .returning();
      await this.work(tx, row!);
      await this.audit.record({ action: 'update', entity: 'event-task', entityId: id, entityRef: task.title, module: 'events', summary: `${done ? 'Completed' : 'Reopened'} task ${task.title}` });
      return clean(row);
    });
  }

  removeTask(user: SessionUser, id: string) {
    assertEvents(user, 'create');
    return this.tx.withTx(async (tx) => {
      const task = await this.task(tx, id);
      await this.work(tx, task, true);
      await tx.delete(eventTasks).where(eq(eventTasks.id, id));
      await this.audit.record({ action: 'delete', entity: 'event-task', entityId: id, entityRef: task.title, module: 'events' });
    });
  }

  /* ---------------------------------------------------------------- documents and receipts */

  async addDocument(user: SessionUser, slug: string, body: { uploadKey: string; name: string; billId?: string }) {
    assertEvents(user, 'edit');
    const upload = await this.storage.verifyUpload(body.uploadKey);
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      assertOpen(ev);
      if (body.billId) await this.eventBill(tx, ev.id, body.billId);
      const folder = body.billId ? 'receipts' : 'events';
      const [last] = await tx
        .select({ v: documents.docVersion })
        .from(documents)
        .where(and(eq(documents.folder, folder), eq(documents.name, body.name)))
        .orderBy(desc(documents.docVersion))
        .limit(1);
      const doc = await this.storage.createDocument(tx, upload, {
        name: body.name,
        folder,
        docVersion: (last?.v ?? 0) + 1,
        link: body.billId ? { entityType: 'bill', entityId: body.billId } : { entityType: 'event', entityId: ev.id },
      });
      await this.log('create', ev, `Uploaded ${body.name}`);
      const { storageKey: _k, ...view } = clean(doc);
      return view;
    });
  }

  /** Ties an events-department bill to the event, so it counts in the budget actuals. No money moves. */
  linkBill(user: SessionUser, slug: string, billId: string, budgetCategory?: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      assertOpen(ev);
      const [bill] = await tx.select().from(bills).where(eq(bills.id, billId)).for('update');
      if (!bill || bill.departmentId !== 'events') throw new AppError('not-found', 'Bill not found.');
      if (bill.status === 'void') throw new AppError('conflict', 'This bill was rejected.');
      if (bill.sourceType && !(bill.sourceType === 'event' && bill.sourceId === ev.id)) throw new AppError('conflict', `${bill.ref} is already linked elsewhere.`);
      await tx
        .update(bills)
        .set({ sourceType: 'event', sourceId: ev.id, ...(budgetCategory && { budgetCategory }), version: bill.version + 1 })
        .where(eq(bills.id, bill.id));
      await this.log('update', ev, `Linked bill ${bill.ref} to ${ev.name}`);
      return { billId, ref: bill.ref };
    });
  }

  unlinkBill(user: SessionUser, slug: string, billId: string) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      assertOpen(ev);
      const bill = await this.eventBill(tx, ev.id, billId);
      await tx.update(bills).set({ sourceType: null, sourceId: null, version: bill.version + 1 }).where(eq(bills.id, bill.id));
      await this.log('update', ev, `Unlinked bill ${bill.ref} from ${ev.name}`);
    });
  }

  private async eventBill(tx: Tx, eventId: string, billId: string) {
    const [bill] = await tx
      .select()
      .from(bills)
      .where(and(eq(bills.id, billId), eq(bills.sourceType, 'event'), inArray(bills.sourceId, [eventId])));
    if (!bill) throw new AppError('not-found', 'Bill not found on this event.');
    return bill;
  }

  remind(user: SessionUser, slug: string, body: z.output<typeof s.reminderSchema>) {
    assertEvents(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const bill = await this.eventBill(tx, ev.id, body.billId);
      const to = await this.activeUser(tx, body.toUserId);
      await this.notify.notify(tx, { userIds: [to.id], type: 'reminder', module: 'events', title: 'Receipt needed', body: body.message, href: `/events/${ev.slug}/budget` });
      await this.log('update', ev, `Reminded ${to.name} to upload the receipt for ${bill.ref}`);
    });
  }
}
