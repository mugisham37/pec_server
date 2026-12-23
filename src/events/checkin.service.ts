import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, gt, inArray, isNull, ne } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { checkIns, events, tickets, ticketSales, ticketTypes, users } from '../database/schema/index.js';
import { decrypt } from '../shared/auth/secrets.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { assertEvents, assertOpen } from './context.js';
import { clean, EventsRepository, eventView, type EventRow } from './events.repository.js';
import { parseScan, verdict, verifyQr } from './events.rules.js';
import type { Scan } from './events.schemas.js';

const UNDO_MS = 15 * 60_000;
type CheckIn = typeof checkIns.$inferSelect;

@Injectable()
export class CheckInService {
  constructor(
    private readonly tx: TxService,
    private readonly repo: EventsRepository,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private log(ev: EventRow, summary: string, ref = ev.name) {
    return this.audit.record({ action: 'update', entity: 'event', entityId: ev.id, entityRef: ref, summary, module: 'events' });
  }

  /** The ticket row stays locked, so two gates scanning it queue up. */
  private async find(tx: Tx, input: string) {
    const scan = parseScan(input);
    const [ticket] = await tx
      .select()
      .from(tickets)
      .where('code' in scan ? eq(tickets.code, scan.code) : eq(tickets.id, scan.ticketId))
      .for('update');
    if (!ticket) return undefined;
    if ('signature' in scan && !verifyQr(this.config.get('TICKET_QR_SECRET', { infer: true }), ticket, scan.signature)) return undefined;
    const [sale] = await tx.select().from(ticketSales).where(eq(ticketSales.id, ticket.saleId));
    const [type] = await tx.select().from(ticketTypes).where(eq(ticketTypes.id, ticket.ticketTypeId));
    const [admission] = await tx
      .select()
      .from(checkIns)
      .where(and(eq(checkIns.ticketId, ticket.id), eq(checkIns.conflict, false)));
    return { ticket, sale, type, admission: admission as CheckIn | undefined };
  }

  private judge(ev: EventRow, found: NonNullable<Awaited<ReturnType<CheckInService['find']>>>, gate: string, now: Date, allowGate?: boolean) {
    return verdict({
      eventId: ev.id,
      ticket: found.ticket,
      saleStatus: found.sale.status,
      used: !!found.admission,
      startsAt: ev.startsAt,
      doorsOpenedAt: ev.doorsOpenedAt,
      typeGate: found.type.gate,
      gate,
      now,
      allowGate,
    });
  }

  private view(found: NonNullable<Awaited<ReturnType<CheckInService['find']>>>) {
    return {
      ticket: { id: found.ticket.id, code: found.ticket.code, holder: found.ticket.holder, status: found.ticket.status },
      ticketType: { id: found.type.id, name: found.type.name, gate: found.type.gate },
      orderRef: found.sale.orderRef,
    };
  }

  private async admit(tx: Tx, ev: EventRow, ticketId: string, staffId: string, at: Date, scan: Scan, extra: { offlineSynced?: boolean; conflict?: boolean } = {}) {
    const [row] = await tx
      .insert(checkIns)
      .values({ companyId: ev.companyId, createdBy: staffId, ticketId, eventId: ev.id, at, gate: scan.gate, deviceId: scan.deviceId, staffId, ...extra })
      .returning();
    if (!extra.conflict) await tx.update(tickets).set({ status: 'used' }).where(eq(tickets.id, ticketId));
    return row;
  }

  checkIn(user: SessionUser, slug: string, scan: Scan) {
    assertEvents(user, 'check-in');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      assertOpen(ev);
      const found = await this.find(tx, scan.code);
      if (!found) return { verdict: 'not-found' as const };
      const result = this.judge(ev, found, scan.gate, this.clock.now(), scan.allowGate);
      if (result !== 'valid') return { verdict: result, ...this.view(found), checkIn: found.admission && clean(found.admission) };
      const row = await this.admit(tx, ev, found.ticket.id, user.userId, this.clock.now(), scan);
      if (scan.allowGate && found.type.gate && found.type.gate !== scan.gate)
        await this.log(ev, `Allowed ${found.type.name} ticket in at ${scan.gate} (supervisor override)`, found.ticket.code);
      else await this.log(ev, `Checked in ${found.ticket.code} at ${scan.gate}`, found.ticket.code);
      return { verdict: result, ...this.view(found), ticket: { ...this.view(found).ticket, status: 'used' as const }, checkIn: clean(row) };
    });
  }

  /**
   * Scans made offline, oldest first. Replaying the same scan (ticket, device, time) changes nothing;
   * a ticket another device already let in is recorded as a conflict for review.
   */
  sync(user: SessionUser, slug: string, scans: (Scan & { at: string })[]) {
    assertEvents(user, 'check-in');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      assertOpen(ev);
      const results: { code: string; result: 'accepted' | 'conflict' | 'rejected'; verdict?: string; other?: { at: Date; gate: string; deviceId: string } }[] = [];
      // Same lock order in every batch, so two devices syncing together cannot deadlock.
      const ordered = [...scans].sort((a, b) => a.code.trim().toUpperCase().localeCompare(b.code.trim().toUpperCase()) || Date.parse(a.at) - Date.parse(b.at));
      for (const scan of ordered) {
        const at = new Date(Math.min(Date.parse(scan.at), this.clock.now().getTime()));
        const found = await this.find(tx, scan.code);
        if (!found) {
          results.push({ code: scan.code, result: 'rejected', verdict: 'not-found' });
          continue;
        }
        const seen = await tx.select().from(checkIns).where(eq(checkIns.ticketId, found.ticket.id));
        const replay = seen.find((c) => c.deviceId === scan.deviceId && c.at.getTime() === at.getTime());
        const other = found.admission && { at: found.admission.at, gate: found.admission.gate, deviceId: found.admission.deviceId };
        if (replay) {
          results.push({ code: scan.code, result: replay.conflict ? 'conflict' : 'accepted', other: replay.conflict ? other : undefined });
          continue;
        }
        // The person is already inside: the gate and doors rules can no longer turn them away.
        const result = this.judge({ ...ev, doorsOpenedAt: ev.doorsOpenedAt ?? at }, found, scan.gate, at, true);
        if (result === 'valid') {
          await this.admit(tx, ev, found.ticket.id, user.userId, at, scan, { offlineSynced: true });
          results.push({ code: scan.code, result: 'accepted' });
        } else if (result === 'already-used' && other) {
          await this.admit(tx, ev, found.ticket.id, user.userId, at, scan, { offlineSynced: true, conflict: true });
          await this.log(ev, `Offline scan of ${found.ticket.code} conflicts with ${other.gate}; flagged for review`, found.ticket.code);
          results.push({ code: scan.code, result: 'conflict', verdict: result, other });
        } else {
          await this.log(ev, `Offline scan of ${found.ticket.code} rejected: ${result}`, found.ticket.code);
          results.push({ code: scan.code, result: 'rejected', verdict: result });
        }
      }
      const synced = results.filter((r) => r.result === 'accepted').length;
      await this.log(ev, `Synced ${synced} offline scans`);
      return { synced, conflicts: results.filter((r) => r.result === 'conflict'), results };
    });
  }

  undo(user: SessionUser, id: string) {
    assertEvents(user, 'check-in');
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(checkIns).where(eq(checkIns.id, id)).for('update');
      if (!row) throw new AppError('not-found', 'Check-in not found.');
      const ev = await this.repo.event(tx, { id: row.eventId });
      assertOpen(ev);
      if (this.clock.now().getTime() - row.createdAt.getTime() > UNDO_MS) throw new AppError('conflict', 'The undo window has passed.');
      await tx.delete(checkIns).where(row.conflict ? eq(checkIns.id, id) : eq(checkIns.ticketId, row.ticketId));
      if (!row.conflict)
        await tx
          .update(tickets)
          .set({ status: 'valid' })
          .where(and(eq(tickets.id, row.ticketId), eq(tickets.status, 'used')));
      await this.log(ev, 'Undid a check-in');
      return clean(row);
    });
  }

  openDoors(user: SessionUser, slug: string) {
    assertEvents(user, 'check-in');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug }, true);
      assertOpen(ev);
      if (ev.status === 'cancelled') throw new AppError('conflict', 'This event is cancelled.');
      const [row] = await tx
        .update(events)
        .set({ doorsOpenedAt: ev.doorsOpenedAt ?? this.clock.now(), version: ev.version + 1 })
        .where(eq(events.id, ev.id))
        .returning();
      await this.log(ev, `Opened doors for ${ev.name}`);
      return eventView(row);
    });
  }

  /**
   * What a scanner caches for offline use. Other open events' tickets are included (code only) so
   * "wrong event" works offline. `since` returns only rows changed after the last fetch.
   */
  list(user: SessionUser, slug: string, since?: string) {
    assertEvents(user, 'check-in');
    const after = since ? new Date(since) : undefined;
    return this.tx.withTx(async (tx) => {
      // Read the clock first: anything written while we query comes again next time.
      const fetchedAt = this.clock.now();
      const ev = await this.repo.event(tx, { slug });
      const open = await tx
        .select({ id: events.id, name: events.name, startsAt: events.startsAt })
        .from(events)
        .where(and(ne(events.status, 'closed'), isNull(events.deletedAt)));
      const list = await tx
        .select({ id: tickets.id, code: tickets.code, eventId: tickets.eventId, saleId: tickets.saleId, ticketTypeId: tickets.ticketTypeId, status: tickets.status, holder: tickets.holder })
        .from(tickets)
        .where(
          and(
            inArray(
              tickets.eventId,
              open.map((e) => e.id),
            ),
            after ? gt(tickets.updatedAt, after) : undefined,
          ),
        );
      return {
        events: open,
        // shortcut: an undone check-in shows in a delta only as the ticket returning to "valid".
        tickets: list.map((t) => (t.eventId === ev.id ? t : { id: t.id, code: t.code, eventId: t.eventId })),
        ticketSales: await tx
          .select({
            id: ticketSales.id,
            status: ticketSales.status,
            buyerName: ticketSales.buyerName,
            buyerPhone: ticketSales.buyerPhone,
            channel: ticketSales.channel,
            method: ticketSales.method,
            total: ticketSales.total,
            soldAt: ticketSales.soldAt,
            refundedAt: ticketSales.refundedAt,
          })
          .from(ticketSales)
          .where(and(eq(ticketSales.eventId, ev.id), after ? gt(ticketSales.updatedAt, after) : undefined)),
        ticketTypes: (await tx.select().from(ticketTypes).where(eq(ticketTypes.eventId, ev.id))).map(clean),
        checkIns: (
          await tx
            .select()
            .from(checkIns)
            .where(and(eq(checkIns.eventId, ev.id), after ? gt(checkIns.createdAt, after) : undefined))
        ).map(clean),
        fetchedAt,
      };
    });
  }

  /** Door counters: checked in out of sold (paid). */
  context(user: SessionUser, slug: string) {
    assertEvents(user, 'check-in');
    return this.tx.withTx(async (tx) => {
      const ev = await this.repo.event(tx, { slug });
      const types = (await tx.select().from(ticketTypes).where(eq(ticketTypes.eventId, ev.id))).sort((a, b) => (a.sort ?? 0) - (b.sort ?? 0));
      const paid = await tx
        .select({ typeId: tickets.ticketTypeId, status: tickets.status })
        .from(tickets)
        .innerJoin(ticketSales, eq(ticketSales.id, tickets.saleId))
        .where(and(eq(tickets.eventId, ev.id), eq(ticketSales.status, 'paid')));
      const byType = types.map((t) => {
        const mine = paid.filter((x) => x.typeId === t.id);
        return { ticketType: clean(t), sold: mine.length, checkedIn: mine.filter((x) => x.status === 'used').length };
      });
      const [organizer] = await tx.select({ id: users.id, name: users.name, phoneEnc: users.phoneEnc }).from(users).where(eq(users.id, ev.organizerId));
      const supervisor = organizer && { id: organizer.id, name: organizer.name, phone: organizer.phoneEnc ? decrypt(this.config.get('PII_KEY', { infer: true }), organizer.phoneEnc) : null };
      return {
        event: eventView(ev),
        supervisor,
        counter: { sold: paid.length, checkedIn: byType.reduce((n, b) => n + b.checkedIn, 0), byType },
      };
    });
  }
}
