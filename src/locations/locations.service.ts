import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, inArray, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { holds } from '../database/schema/commerce.js';
import { venues } from '../database/schema/events.js';
import { locations } from '../database/schema/locations.js';
import { stockLevels } from '../database/schema/stock.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { CompanyContext } from '../shared/tenancy.js';
import type * as s from './locations.schemas.js';

export type Location = typeof locations.$inferSelect;
export type Seat = { id: string; label: string; accessible: boolean; priceZone?: string; section: string; row: string };

const who = () => {
  const { companyId, userId } = CompanyContext.require();
  return { companyId, createdBy: userId };
};

const OWNER = {
  site: 'real-estate', building: 'real-estate', block: 'real-estate', floor: 'real-estate', unit: 'real-estate',
  warehouse: 'ecommerce', shop: 'ecommerce', bin: 'ecommerce',
  venue: 'events', zone: 'events', section: 'events', row: 'events', seat: 'events', table: 'events', gate: 'events',
} as const;

/** A location is edited by the business that uses its kind. */
const allow = (user: SessionUser, kind: Location['kind']) => assertCan(user, OWNER[kind], 'edit', { department: OWNER[kind] });

/** Ids of a location and everything under it. */
export async function subtree(tx: Tx, rootId: string): Promise<string[]> {
  const result = await tx.execute(sql`
    with recursive t as (
      select id from locations.locations where id = ${rootId}
      union all select l.id from locations.locations l join t on l.parent_id = t.id
    ) select id from t`);
  return (result as unknown as { rows: { id: string }[] }).rows.map((r) => r.id);
}

/** Live seats of a venue in display order, with their section and row names. */
export async function seatsOf(tx: Tx, venueLocationId: string): Promise<Seat[]> {
  const ids = await subtree(tx, venueLocationId);
  const rows = ids.length ? await tx.select().from(locations).where(and(inArray(locations.id, ids), isNull(locations.archivedAt))).orderBy(asc(locations.sort)) : [];
  const byId = new Map(rows.map((r) => [r.id, r]));
  return rows
    .filter((r) => r.kind === 'seat')
    .map((r) => {
      const row = byId.get(r.parentId!)!;
      return { id: r.id, label: r.name, accessible: !!r.attrs.accessible, priceZone: r.attrs.priceZone as string | undefined, section: byId.get(row.parentId!)!.name, row: row.name };
    });
}

@Injectable()
export class LocationsService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
  ) {}

  private record(l: Location, action: 'create' | 'update', summary: string) {
    return this.audit.record({ action, entity: 'location', entityId: l.id, entityRef: l.name, summary, module: 'settings' });
  }

  private async one(tx: Tx, id: string) {
    const [row] = await tx.select().from(locations).where(eq(locations.id, id)).for('update');
    if (!row || row.archivedAt) throw new AppError('not-found', 'Location not found.');
    return row;
  }

  tree(q: z.output<typeof s.treeQuery>) {
    return this.tx.withTx(async (tx) => {
      const ids = q.rootId ? await subtree(tx, q.rootId) : undefined;
      const rows = await tx
        .select()
        .from(locations)
        .where(and(ids ? inArray(locations.id, ids) : undefined, q.archived ? undefined : isNull(locations.archivedAt)))
        .orderBy(asc(locations.sort), asc(locations.name));
      const nodes = new Map(rows.map((r) => [r.id, { ...r, children: [] as unknown[] }]));
      const roots: unknown[] = [];
      for (const n of nodes.values()) (n.parentId && nodes.has(n.parentId) ? nodes.get(n.parentId)!.children : roots).push(n);
      return { items: roots };
    });
  }

  create(user: SessionUser, input: z.output<typeof s.createBody>) {
    allow(user, input.kind);
    return this.tx.withTx(async (tx) => {
      if (input.parentId) await this.one(tx, input.parentId);
      const [row] = await tx.insert(locations).values({ ...who(), ...input }).returning();
      await this.record(row, 'create', `Added ${row.kind} ${row.name}`);
      return row;
    });
  }

  private async save(tx: Tx, l: Location, set: Partial<Location>, summary: string) {
    const [row] = await tx.update(locations).set({ ...set, version: l.version + 1 }).where(eq(locations.id, l.id)).returning();
    await this.record(row, 'update', summary);
    return row;
  }

  update(user: SessionUser, id: string, patch: z.output<typeof s.updateBody>, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const l = await this.one(tx, id);
      allow(user, l.kind);
      if (ifMatch !== undefined && l.version !== ifMatch) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
      return this.save(tx, l, patch, `Updated ${l.name}`);
    });
  }

  move(user: SessionUser, id: string, { parentId, sort }: z.output<typeof s.moveBody>) {
    return this.tx.withTx(async (tx) => {
      const l = await this.one(tx, id);
      allow(user, l.kind);
      if (parentId) {
        await this.one(tx, parentId);
        if ((await subtree(tx, id)).includes(parentId)) throw new AppError('invalid', "A location can't go inside itself.");
      }
      return this.save(tx, l, { parentId, ...(sort !== undefined && { sort }) }, `Moved ${l.name}`);
    });
  }

  /** Archives the whole branch; refused while any of it holds stock. */
  archive(user: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const l = await this.one(tx, id);
      allow(user, l.kind);
      const ids = await subtree(tx, id);
      const [busy] = await tx.select({ id: stockLevels.id }).from(stockLevels).where(and(inArray(stockLevels.locationId, ids), sql`(${stockLevels.onHand} <> 0 or ${stockLevels.reserved} <> 0)`)).limit(1);
      if (busy) throw new AppError('conflict', `${l.name} still holds stock. Transfer it out first.`);
      await tx.update(locations).set({ archivedAt: new Date() }).where(and(inArray(locations.id, ids), isNull(locations.archivedAt)));
      await this.record(l, 'update', `Archived ${l.name}`);
      return { archived: ids.length };
    });
  }

  private async venueRoot(tx: Tx, venueId: string) {
    const [venue] = await tx.select().from(venues).where(eq(venues.id, venueId)).for('update');
    if (!venue) throw new AppError('not-found', 'Venue not found.');
    return venue;
  }

  seatMap(venueId: string) {
    return this.tx.withTx(async (tx) => {
      const venue = await this.venueRoot(tx, venueId);
      return { venueId, locationId: venue.locationId, seats: venue.locationId ? await seatsOf(tx, venue.locationId) : [] };
    });
  }

  /** Replaces the venue's layout: old sections are archived, the new ones bulk-created. */
  saveSeatMap(user: SessionUser, venueId: string, input: z.output<typeof s.seatMapBody>) {
    allow(user, 'venue');
    return this.tx.withTx(async (tx) => {
      const venue = await this.venueRoot(tx, venueId);
      let rootId = venue.locationId;
      if (!rootId) {
        const [root] = await tx.insert(locations).values({ ...who(), kind: 'venue', name: venue.name, capacity: venue.capacity }).returning();
        rootId = root.id;
        await tx.update(venues).set({ locationId: rootId }).where(eq(venues.id, venueId));
      }
      const old = (await subtree(tx, rootId)).filter((x) => x !== rootId);
      if (old.length) {
        const [live] = await tx.select({ id: holds.id }).from(holds).where(and(eq(holds.kind, 'seat'), inArray(holds.refId, old), sql`${holds.status} in ('active', 'converted')`, gt(holds.expiresAt, new Date()))).limit(1);
        // shortcut: also blocks while a sold seat's hold row is unexpired only; check sold seats once maps are edited mid-sale.
        if (live) throw new AppError('conflict', 'Seats of this venue are being sold. Change the layout after the sale.');
        await tx.update(locations).set({ archivedAt: new Date() }).where(and(inArray(locations.id, old), isNull(locations.archivedAt)));
      }
      const rows: (typeof locations.$inferInsert)[] = [];
      let seats = 0;
      input.sections.forEach((section, si) => {
        const sectionId = uuidv7();
        rows.push({ ...who(), id: sectionId, parentId: rootId, kind: 'section', name: section.name, sort: si });
        section.rows.forEach((row, ri) => {
          const rowId = uuidv7();
          rows.push({ ...who(), id: rowId, parentId: sectionId, kind: 'row', name: row.name, sort: ri });
          row.seats.forEach((seat, i) => {
            const priceZone = seat.priceZone ?? section.priceZone;
            seats++;
            rows.push({ ...who(), parentId: rowId, kind: 'seat', name: seat.label, sort: seats, attrs: { accessible: seat.accessible, ...(priceZone && { priceZone }) } });
          });
        });
      });
      if (seats > 20_000) throw new AppError('invalid', 'A seat map holds at most 20,000 seats.');
      for (let i = 0; i < rows.length; i += 1000) await tx.insert(locations).values(rows.slice(i, i + 1000));
      await this.audit.record({ action: 'update', entity: 'venue', entityId: venueId, entityRef: venue.name, summary: `Saved a seat map of ${seats} seats`, module: 'events' });
      return { locationId: rootId, sections: input.sections.length, seats };
    });
  }
}
