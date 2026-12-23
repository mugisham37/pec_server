import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, gte, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { leaveRequests, staffRecords } from '../database/schema/compliance.js';
import { eventRecords } from '../database/schema/events-v2.js';
import { events } from '../database/schema/events.js';
import { leases } from '../database/schema/real-estate.js';
import { rentalRecords } from '../database/schema/rentals.js';
import { posShifts } from '../database/schema/shop.js';
import { calendarFeeds, workItems } from '../database/schema/work.js';
import { TxService } from '../database/tx.service.js';
import type { Module } from '../domain/permissions.js';
import { loadActor } from '../shared/approvals/actor.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { randomToken, sha256 } from '../shared/auth/secrets.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import { visible } from '../work/work.service.js';
import { CalendarSources } from './calendar.sources.js';
import { toIcs, type CalendarItem } from './ics.js';

const may = (user: SessionUser, module: Module) => {
  try {
    assertCan(user, module, 'view');
    return true;
  } catch {
    return false;
  }
};
const DAY = 86_400_000;

/** Anything with a time slot, from whoever owns it (plan §6.4). */
@Injectable()
export class CalendarService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
    @InjectDrizzle() private readonly db: Database,
    private readonly sources: CalendarSources,
  ) {}

  /** `from` inclusive, `to` exclusive. Each source shows only what the user may already see. */
  items(user: SessionUser, from: Date, to: Date) {
    return this.tx.withTx(async (tx) => {
      const items: CalendarItem[] = [];
      if (may(user, 'events'))
        for (const e of await tx.select().from(events).where(and(isNull(events.deletedAt), lt(events.startsAt, to), gte(events.endsAt, from))))
          items.push({ id: e.id, type: 'event', title: e.name, start: e.startsAt, end: e.endsAt, href: `/events/${e.slug}` });

      // Event rosters: your own shifts always, everyone's with events access.
      for (const x of await tx
        .select({ shift: eventRecords, slug: events.slug, event: events.name })
        .from(eventRecords)
        .innerJoin(events, eq(events.id, eventRecords.eventId))
        .where(and(eq(eventRecords.kind, 'shift'), ne(eventRecords.status, 'archived'), gte(eventRecords.startsAt, from), lt(eventRecords.startsAt, to), may(user, 'events') ? undefined : sql`${eventRecords.data}->>'userId' = ${user.userId}`)))
        items.push({ id: x.shift.id, type: 'shift', title: `${x.shift.title} – ${x.event}`, start: x.shift.startsAt!, end: x.shift.endsAt ?? undefined, href: `/events/manage/shift?event=${x.slug}` });

      if (may(user, 'real-estate'))
        for (const v of await tx.select().from(rentalRecords).where(and(eq(rentalRecords.kind, 'viewings'), eq(rentalRecords.status, 'booked'), gte(rentalRecords.at, from), lt(rentalRecords.at, to))))
          items.push({ id: v.id, type: 'viewing', title: `Viewing ${v.ref}`, start: v.at!, href: '/real-estate/viewings' });

      if (may(user, 'real-estate')) {
        const [first, last] = [from, to].map((d) => d.toISOString().slice(0, 10)) as [string, string];
        const allDay = (date: string) => ({ start: new Date(`${date}T00:00:00Z`), allDay: true });
        for (const l of await tx.select().from(leases).where(and(ne(leases.status, 'ended'), gte(leases.start, first), lt(leases.start, last), isNull(leases.renewalOfId))))
          items.push({ id: l.id, type: 'move-in', title: `Move-in ${l.ref}`, ...allDay(l.start), href: `/real-estate/leases/${l.ref}` });
        for (const l of await tx.select().from(leases).where(and(isNotNull(leases.notice), gte(leases.end, first), lt(leases.end, last))))
          items.push({ id: l.id, type: 'move-out', title: `Move-out ${l.ref}`, ...allDay(l.end), href: `/real-estate/leases/${l.ref}` });
        // Asked from the account and not yet acknowledged: the lease still has its old end.
        for (const m of await tx.select().from(rentalRecords).where(and(eq(rentalRecords.kind, 'move-outs'), eq(rentalRecords.status, 'requested'), gte(rentalRecords.dueOn, first), lt(rentalRecords.dueOn, last))))
          items.push({ id: m.id, type: 'move-out', title: `Move-out asked ${m.ref}`, ...allDay(m.dueOn!), href: '/real-estate/move-outs' });
      }

      // Maintenance, inspections, event tasks, support SLAs and deliveries raised as work all come through here.
      for (const w of await tx.select().from(workItems).where(and(visible(user), isNotNull(workItems.dueAt), gte(workItems.dueAt, from), lt(workItems.dueAt, to), ne(workItems.status, 'cancelled'))).limit(1000))
        items.push({ id: w.id, type: 'work', title: w.title, start: w.dueAt!, href: w.entityType === 'support-ticket' ? `/support?ticket=${w.entityId}` : '/' });

      if (may(user, 'ecommerce'))
        for (const s of await tx.select().from(posShifts).where(and(gte(posShifts.createdAt, from), lt(posShifts.createdAt, to))))
          items.push({ id: s.id, type: 'shift', title: `Till shift (${s.status})`, start: s.createdAt, end: s.closedAt ?? undefined, href: '/ecommerce' });

      const leave = await tx
        .select({ id: leaveRequests.id, start: leaveRequests.startDate, end: leaveRequests.endDate, name: staffRecords.name, userId: staffRecords.userId, departmentId: staffRecords.departmentId })
        .from(leaveRequests)
        .innerJoin(staffRecords, eq(staffRecords.id, leaveRequests.staffId))
        .where(and(eq(leaveRequests.status, 'approved'), sql`${leaveRequests.startDate} < ${to.toISOString().slice(0, 10)} and ${leaveRequests.endDate} >= ${from.toISOString().slice(0, 10)}`));
      for (const l of leave)
        if (l.userId === user.userId || l.departmentId === user.departmentId || may(user, 'users'))
          items.push({ id: l.id, type: 'leave', title: `${l.name} on leave`, start: new Date(`${l.start}T00:00:00Z`), end: new Date(`${l.end}T00:00:00Z`), allDay: true, href: '/hr' });

      items.push(...(await this.sources.items(user, from, to)));
      return items.sort((a, b) => a.start.getTime() - b.start.getTime());
    });
  }

  /** A new secret link; the old one stops working. Only its hash is kept, so it is shown once. */
  createFeed(user: SessionUser) {
    const token = randomToken();
    return this.tx.withTx(async (tx) => {
      const set = { tokenHash: sha256(token) };
      await tx.insert(calendarFeeds).values({ companyId: CompanyContext.require().companyId, createdBy: user.userId, userId: user.userId, ...set }).onConflictDoUpdate({ target: calendarFeeds.userId, set });
      await this.audit.record({ action: 'create', entity: 'calendar-feed', entityId: user.userId, module: 'admin', summary: 'Created a calendar feed link' });
      return { url: `${this.config.get('APP_ORIGIN', { infer: true })}/api/public/v1/calendar/${token}.ics` };
    });
  }

  /** The token says who is asking, so the lookup is cross-company; the items are then read as that user. */
  async feed(file: string) {
    const [found] = await this.db.select({ userId: calendarFeeds.userId, companyId: calendarFeeds.companyId }).from(calendarFeeds).where(eq(calendarFeeds.tokenHash, sha256(file.replace(/\.ics$/, ''))));
    if (!found) throw new AppError('not-found', 'Calendar not found.');
    return CompanyContext.run(found, async () => {
      const a = await this.tx.withTx((tx) => loadActor(tx, found.userId));
      if (a.status !== 'active') throw new AppError('not-found', 'Calendar not found.');
      const user: SessionUser = { userId: a.id, companyId: found.companyId, role: a.role, departmentId: a.department ?? null, permissions: a.grants ?? {}, approvalLimit: 0, accessEndsAt: a.accessEndsAt ?? null, mfa: true };
      const now = this.clock.now();
      return toIcs(await this.items(user, new Date(now.getTime() - 30 * DAY), new Date(now.getTime() + 180 * DAY)), now);
    });
  }
}
