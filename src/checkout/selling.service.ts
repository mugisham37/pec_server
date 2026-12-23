import { Injectable } from '@nestjs/common';
import { asc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { priceListItems, priceListParties, priceLists, promotionRedemptions, promotions } from '../database/schema/commerce.js';
import { events } from '../database/schema/events.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import type * as s from './checkout.schemas.js';
import type { PriceList, Promotion } from './pricing.js';

const who = () => {
  const { companyId, userId } = CompanyContext.require();
  return { companyId, createdBy: userId };
};

/** Price lists and promotions: what staff maintain and what checkout reads. */
@Injectable()
export class SellingService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
  ) {}

  async lists(tx: Tx): Promise<(PriceList & { name: string })[]> {
    const lists = await tx.select().from(priceLists).orderBy(asc(priceLists.name));
    const items = await tx.select().from(priceListItems);
    const parties = await tx.select().from(priceListParties);
    return lists.map((l) => ({ ...l, items: items.filter((i) => i.priceListId === l.id), partyIds: parties.filter((p) => p.priceListId === l.id).map((p) => p.partyId) }));
  }

  /** Active promotions with their use counts for one buyer. */
  async promotions(tx: Tx, buyerKey?: string): Promise<Promotion[]> {
    const rows = await tx.select().from(promotions).where(eq(promotions.active, true)).orderBy(asc(promotions.createdAt));
    if (!rows.length) return [];
    const used = await tx
      .select({
        id: promotionRedemptions.promotionId,
        all: sql<number>`count(*)`.mapWith(Number),
        mine: sql<number>`count(*) filter (where ${promotionRedemptions.buyerKey} = ${buyerKey ?? ''})`.mapWith(Number),
      })
      .from(promotionRedemptions)
      .where(sql`${promotionRedemptions.status} <> 'released'`)
      .groupBy(promotionRedemptions.promotionId);
    return rows.map((p) => {
      const u = used.find((x) => x.id === p.id);
      return { ...p, used: u?.all ?? 0, usedByBuyer: u?.mine ?? 0 };
    });
  }

  private record(entity: string, id: string, name: string, action: 'create' | 'update') {
    return this.audit.record({ action, entity, entityId: id, entityRef: name, summary: `${action === 'create' ? 'Added' : 'Changed'} ${name}`, module: 'ecommerce' });
  }

  listPromotions() {
    return this.tx.withTx(async (tx) => ({ items: await tx.select().from(promotions).orderBy(asc(promotions.name)) }));
  }

  savePromotion(input: z.output<typeof s.promotionBody>, id?: string, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      if (!id) {
        const [row] = await tx.insert(promotions).values({ ...who(), ...input }).returning();
        await this.record('promotion', row.id, row.name, 'create');
        return row;
      }
      const [old] = await tx.select().from(promotions).where(eq(promotions.id, id)).for('update');
      if (!old) throw new AppError('not-found', 'Promotion not found.');
      if (ifMatch !== undefined && old.version !== ifMatch) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
      const [row] = await tx.update(promotions).set({ ...input, version: old.version + 1 }).where(eq(promotions.id, id)).returning();
      await this.record('promotion', row.id, row.name, 'update');
      return row;
    });
  }

  listPriceLists() {
    return this.tx.withTx(async (tx) => ({ items: await this.lists(tx) }));
  }

  savePriceList({ items, partyIds, ...input }: z.output<typeof s.priceListBody>, id?: string, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      let row: typeof priceLists.$inferSelect;
      if (!id) [row] = await tx.insert(priceLists).values({ ...who(), ...input }).returning();
      else {
        const [old] = await tx.select().from(priceLists).where(eq(priceLists.id, id)).for('update');
        if (!old) throw new AppError('not-found', 'Price list not found.');
        if (ifMatch !== undefined && old.version !== ifMatch) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
        [row] = await tx.update(priceLists).set({ ...input, version: old.version + 1 }).where(eq(priceLists.id, id)).returning();
        await tx.delete(priceListItems).where(inArray(priceListItems.priceListId, [id]));
        await tx.delete(priceListParties).where(eq(priceListParties.priceListId, id));
      }
      if (items.length) await tx.insert(priceListItems).values(items.map((i) => ({ ...who(), priceListId: row.id, ...i })));
      if (partyIds.length) await tx.insert(priceListParties).values([...new Set(partyIds)].map((partyId) => ({ ...who(), priceListId: row.id, partyId })));
      await this.record('price-list', row.id, row.name, id ? 'update' : 'create');
      return { ...row, items, partyIds };
    });
  }

  setWaitingRoom(slug: string, size: number | null) {
    return this.tx.withTx(async (tx) => {
      const [ev] = await tx.update(events).set({ waitingRoomSize: size }).where(eq(events.slug, slug)).returning();
      if (!ev) throw new AppError('not-found', 'Event not found.');
      await this.audit.record({ action: 'update', entity: 'event', entityId: ev.id, entityRef: ev.name, summary: size ? `Waiting room on (${size} at once)` : 'Waiting room off', module: 'events' });
      return { size };
    });
  }
}
