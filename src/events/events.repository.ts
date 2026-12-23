import { Injectable } from '@nestjs/common';
import { and, eq, inArray, isNull, notInArray, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { bills, checkIns, documentLinks, eventBudgetLines, events, ticketSales, ticketTypes, users } from '../database/schema/index.js';
import { AppError } from '../shared/errors.js';
import type { Snapshot } from './events.rules.js';

export type EventRow = typeof events.$inferSelect;

/** Row → response: no tenant or bookkeeping columns. */
export function eventView(row: EventRow) {
  const { companyId: _c, deletedAt: _d, ...rest } = row;
  return rest;
}
export function clean<T extends { companyId: string }>(row: T) {
  const { companyId: _c, ...rest } = row;
  return rest;
}

@Injectable()
export class EventsRepository {
  /** The live event by slug or id. `lock` serialises sales, door and state changes of one event. */
  async event(tx: Tx, key: { slug: string } | { id: string }, lock = false): Promise<EventRow> {
    const query = tx
      .select()
      .from(events)
      .where(and('slug' in key ? eq(events.slug, key.slug) : eq(events.id, key.id), isNull(events.deletedAt)));
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw new AppError('not-found', 'Event not found.');
    return row;
  }

  /** Sales summed per event, category, channel, status and Kigali day: what the pure selectors need, not every sale. */
  async sales(tx: Tx, where: SQL | undefined) {
    const day = sql<string>`to_char(${ticketSales.soldAt} at time zone 'Africa/Kigali', 'YYYY-MM-DD')`;
    const grouped = await tx
      .select({
        eventId: ticketSales.eventId,
        ticketTypeId: ticketSales.ticketTypeId,
        channel: ticketSales.channel,
        status: ticketSales.status,
        day,
        qty: sql<number>`sum(${ticketSales.qty})`.mapWith(Number),
        total: sql<string>`sum(${ticketSales.total})`,
        n: sql<number>`count(*)`.mapWith(Number),
      })
      .from(ticketSales)
      .where(where)
      .groupBy(ticketSales.eventId, ticketSales.ticketTypeId, ticketSales.channel, ticketSales.status, day);
    return grouped.map(({ day: d, total, ...row }) => ({ ...row, total: BigInt(total), soldAt: new Date(`${d}T12:00:00+02:00`) }));
  }

  /** Everything the money and sales selectors need for these events. */
  async snapshot(tx: Tx, ids: string[]): Promise<Snapshot> {
    if (!ids.length) return { types: [], sales: [], checkIns: [], budget: [], bills: [] };
    const types = await tx.select().from(ticketTypes).where(inArray(ticketTypes.eventId, ids));
    const sales = await this.sales(tx, inArray(ticketSales.eventId, ids));
    const scans = await tx
      .select({ eventId: checkIns.eventId, n: sql<number>`count(*)`.mapWith(Number) })
      .from(checkIns)
      .where(and(inArray(checkIns.eventId, ids), eq(checkIns.conflict, false)))
      .groupBy(checkIns.eventId);
    const budget = await tx.select().from(eventBudgetLines).where(inArray(eventBudgetLines.eventId, ids));
    const costs = await tx
      .select()
      .from(bills)
      .where(and(eq(bills.sourceType, 'event'), inArray(bills.sourceId, ids), notInArray(bills.status, ['void', 'draft'])));
    const receipts = costs.length
      ? await tx
          .select({ billId: documentLinks.entityId })
          .from(documentLinks)
          .where(
            and(
              eq(documentLinks.entityType, 'bill'),
              inArray(
                documentLinks.entityId,
                costs.map((b) => b.id),
              ),
            ),
          )
      : [];
    const receipted = new Set(receipts.map((r) => r.billId));
    return { types, sales, checkIns: scans, budget, bills: costs.map((b) => ({ ...b, receipted: receipted.has(b.id) })) };
  }

  async names(tx: Tx, ids: (string | null | undefined)[]) {
    const wanted = [...new Set(ids.filter((x): x is string => !!x))];
    if (!wanted.length) return new Map<string, string>();
    const rows = await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, wanted));
    return new Map(rows.map((u) => [u.id, u.name]));
  }
}
