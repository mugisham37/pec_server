import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { orderLines, orders, products, purchaseOrderLines, purchaseOrders, stockMovements, variants } from '../database/schema/ecommerce.js';
import { batches, serials, stockLevels } from '../database/schema/stock.js';
import type { StockMovement } from '../domain/ecommerce.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { defaultLocationId } from '../locations/locations.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import { averageCost, fefo } from './costing.js';
import { RESERVING } from './ecommerce.rules.js';

export type Move = {
  variantId: string;
  qty: number;
  reason: StockMovement['reason'];
  source?: { type: NonNullable<StockMovement['source']>['type'] | 'transfer' | 'count' | 'import'; id: string };
  note?: string;
  byId?: string;
  /** Default: issues come from the main store first, receipts go to it. */
  locationId?: string;
  /** Cost of incoming units; default is the location's average. */
  unitCost?: bigint;
  batch?: { code: string; expiresOn?: string };
  serials?: string[];
};
export type Moved = Move & { locationId: string; unitCost: bigint };
type Level = typeof stockLevels.$inferSelect;

/** The expense (or equity) side of each movement's stock value; receipts post with the bill, transfers not at all. */
const CONTRA: Partial<Record<StockMovement['reason'], string>> = {
  sale: LEDGER.cogs,
  cancel: LEDGER.cogs,
  return: LEDGER.cogs,
  'write-off': LEDGER.stockLoss,
  adjust: LEDGER.stockLoss,
  opening: LEDGER.openingEquity,
};
export type Stock = { available: number; reserved: number; incoming: number; po?: { ref: string; due: string } };

@Injectable()
export class StockRepository {
  constructor(
    private readonly ledger: LedgerService,
    private readonly clock: Clock,
  ) {}

  /** Variants with their product, locked `FOR UPDATE` in id order so two orders can't deadlock. */
  async lockVariants(tx: Tx, variantIds: string[]) {
    const ids = [...new Set(variantIds)].sort();
    if (!ids.length) return new Map<string, { variant: typeof variants.$inferSelect; product: typeof products.$inferSelect }>();
    const rows = await tx
      .select({ variant: variants, product: products })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(inArray(variants.id, ids))
      .orderBy(asc(variants.id))
      .for('update', { of: variants });
    if (rows.length !== ids.length) throw new AppError('not-found', 'Product variant not found.');
    return new Map(rows.map((r) => [r.variant.id, r]));
  }

  /** Free to sell = sum of movements (reserved orders already took theirs). */
  async available(tx: Tx, variantIds: string[]): Promise<Map<string, number>> {
    if (!variantIds.length) return new Map();
    const rows = await tx
      .select({ id: stockMovements.variantId, qty: sql<number>`sum(${stockMovements.qty})`.mapWith(Number) })
      .from(stockMovements)
      .where(inArray(stockMovements.variantId, variantIds))
      .groupBy(stockMovements.variantId);
    return new Map(rows.map((r) => [r.id, r.qty]));
  }

  /** Available, reserved for open orders and still expected from purchase orders, per variant. */
  async position(tx: Tx, variantIds: string[]): Promise<Map<string, Stock>> {
    if (!variantIds.length) return new Map();
    const free = await this.available(tx, variantIds);
    const held = await tx
      .select({ id: orderLines.variantId, qty: sql<number>`sum(${orderLines.qty})`.mapWith(Number) })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .where(and(inArray(orderLines.variantId, variantIds), inArray(orders.status, RESERVING), eq(orders.reserved, true)))
      .groupBy(orderLines.variantId);
    const coming = await tx
      .select({
        id: purchaseOrderLines.variantId,
        qty: sql<number>`greatest(${purchaseOrderLines.qty} - ${purchaseOrderLines.receivedQty} - ${purchaseOrderLines.damagedQty}, 0)`.mapWith(Number),
        ref: purchaseOrders.ref,
        due: purchaseOrders.expectedAt,
      })
      .from(purchaseOrderLines)
      .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.purchaseOrderId))
      .where(
        and(
          inArray(purchaseOrderLines.variantId, variantIds),
          sql`(${purchaseOrders.status} = 'sent' or (${purchaseOrders.status} = 'partially-received' and ${purchaseOrders.backOrder}))`,
        ),
      )
      .orderBy(purchaseOrders.expectedAt);
    const h = new Map(held.map((r) => [r.id, r.qty]));
    return new Map(
      variantIds.map((id) => {
        const due = coming.filter((r) => r.id === id && r.qty > 0);
        return [id, { available: free.get(id) ?? 0, reserved: h.get(id) ?? 0, incoming: due.reduce((s, r) => s + r.qty, 0), po: due[0] && { ref: due[0].ref, due: due[0].due } }];
      }),
    );
  }

  /** Free to sell less what open online checkouts are holding. */
  async free(tx: Tx, variantIds: string[]): Promise<Map<string, number>> {
    const available = await this.available(tx, variantIds);
    if (!variantIds.length) return available;
    const held = await tx
      .select({ id: stockLevels.variantId, qty: sql<number>`sum(${stockLevels.reserved})`.mapWith(Number) })
      .from(stockLevels)
      .where(inArray(stockLevels.variantId, variantIds))
      .groupBy(stockLevels.variantId);
    for (const h of held) available.set(h.id, (available.get(h.id) ?? 0) - h.qty);
    return available;
  }

  /**
   * Levels per variant, default location first. A variant with no level yet gets one holding everything
   * it moved before stock had locations (this is also the data migration). Caller holds the variant locks.
   */
  async levels(tx: Tx, info: Awaited<ReturnType<StockRepository['lockVariants']>>): Promise<Map<string, Level[]>> {
    const { companyId, userId } = CompanyContext.require();
    const ids = [...info.keys()];
    const main = await defaultLocationId(tx);
    const rows = await tx.select().from(stockLevels).where(inArray(stockLevels.variantId, ids)).orderBy(desc(stockLevels.onHand));
    const missing = ids.filter((id) => !rows.some((r) => r.variantId === id));
    if (missing.length) {
      const sums = await this.available(tx, missing);
      const made = await tx
        .insert(stockLevels)
        .values(missing.map((variantId) => ({ companyId, createdBy: userId, variantId, locationId: main, onHand: sums.get(variantId) ?? 0, avgCost: info.get(variantId)!.product.cost })))
        .returning();
      rows.push(...made);
      // Stock that predates costing enters the books once, here.
      for (const l of made) await this.post(tx, 'opening', { type: 'stock-migration', id: l.variantId }, BigInt(l.onHand) * l.avgCost);
    }
    return new Map(ids.map((id) => [id, rows.filter((r) => r.variantId === id).sort((a, b) => Number(b.locationId === main) - Number(a.locationId === main))]));
  }

  /** One-off step after the migration: give every variant its level in the main store. */
  async migrateToLocations(tx: Tx) {
    const all = await tx.select({ id: variants.id }).from(variants);
    if (all.length) await this.levels(tx, await this.lockVariants(tx, all.map((v) => v.id)));
    return all.length;
  }

  /** Dr/Cr inventory against the reason's account for a signed stock value. */
  private async post(tx: Tx, reason: StockMovement['reason'], source: { type: string; id: string }, value: bigint) {
    const contra = CONTRA[reason];
    if (!contra || value === 0n) return;
    const amount = value > 0n ? value : -value;
    const [dr, cr] = value > 0n ? [LEDGER.inventory, contra] : [contra, LEDGER.inventory];
    await this.ledger.post(tx, {
      date: this.clock.today(),
      memo: `Stock ${reason}`,
      source,
      lines: [
        { account: dr, debit: amount, departmentId: 'ecommerce' },
        { account: cr, credit: amount, departmentId: 'ecommerce' },
      ],
    });
  }

  private async level(tx: Tx, levels: Level[], variantId: string, locationId: string, cost: bigint): Promise<Level> {
    const found = levels.find((l) => l.locationId === locationId);
    if (found) return found;
    const { companyId, userId } = CompanyContext.require();
    const [made] = await tx.insert(stockLevels).values({ companyId, createdBy: userId, variantId, locationId, avgCost: cost }).returning();
    levels.push(made);
    return made;
  }

  /** Splits a move across locations when the caller did not name one. */
  private async place(tx: Tx, m: Move, levels: Level[]): Promise<(Move & { locationId: string })[]> {
    if (m.locationId) return [{ ...m, locationId: m.locationId }];
    const main = await defaultLocationId(tx);
    if (m.qty > 0) {
      // A cancelled sale goes back to the shelves (and at the costs) it left from.
      if (m.reason === 'cancel' && m.source) {
        const sold = await tx
          .select()
          .from(stockMovements)
          .where(and(eq(stockMovements.sourceId, m.source.id), eq(stockMovements.variantId, m.variantId), eq(stockMovements.reason, 'sale')))
          .orderBy(desc(stockMovements.at));
        const back: (Move & { locationId: string })[] = [];
        let left = m.qty;
        for (const s of sold) {
          if (!left || !s.locationId) continue;
          const qty = Math.min(left, -s.qty);
          back.push({ ...m, qty, locationId: s.locationId, unitCost: s.unitCost ?? undefined });
          left -= qty;
        }
        if (left) back.push({ ...m, qty: left, locationId: main });
        return back;
      }
      return [{ ...m, locationId: main }];
    }
    const out: (Move & { locationId: string })[] = [];
    let need = -m.qty;
    for (const l of levels) {
      const qty = Math.min(need, Math.max(0, l.onHand - l.reserved));
      if (!qty) continue;
      out.push({ ...m, qty: -qty, locationId: l.locationId });
      need -= qty;
    }
    // Only reachable for products that allow negative stock.
    if (need) out.push({ ...m, qty: -need, locationId: main });
    return out;
  }

  private async track(tx: Tx, m: Moved) {
    const { companyId, userId } = CompanyContext.require();
    const key = { companyId, createdBy: userId, variantId: m.variantId, locationId: m.locationId };
    if (m.qty > 0 && m.batch)
      await tx
        .insert(batches)
        .values({ ...key, code: m.batch.code, expiresOn: m.batch.expiresOn, qty: m.qty })
        .onConflictDoUpdate({ target: [batches.variantId, batches.locationId, batches.code], set: { qty: sql`${batches.qty} + ${m.qty}` } });
    if (m.qty < 0) {
      const here = await tx.select().from(batches).where(and(eq(batches.variantId, m.variantId), eq(batches.locationId, m.locationId), sql`${batches.qty} > 0`));
      for (const { batch, take } of fefo(here, -m.qty))
        await tx.update(batches).set({ qty: batch.qty - take }).where(eq(batches.id, batch.id));
    }
    if (!m.serials?.length) return;
    if (m.serials.length !== Math.abs(m.qty)) throw new AppError('invalid', 'Give one serial number per unit.');
    if (m.qty > 0)
      await tx
        .insert(serials)
        .values(m.serials.map((serial) => ({ ...key, serial, sourceId: m.source?.id })))
        .onConflictDoUpdate({ target: [serials.companyId, serials.variantId, serials.serial], set: { status: 'in-stock', locationId: m.locationId } });
    else {
      const gone = await tx
        .update(serials)
        .set({ status: m.reason === 'sale' ? 'sold' : 'removed', sourceId: m.source?.id })
        .where(and(eq(serials.variantId, m.variantId), eq(serials.locationId, m.locationId), eq(serials.status, 'in-stock'), inArray(serials.serial, m.serials)))
        .returning({ id: serials.id });
      if (gone.length !== m.serials.length) throw new AppError('conflict', 'Some serial numbers are not in stock at this location.');
    }
  }

  /**
   * The only writer of stock movements: locks the variants, refuses to take a product below zero unless
   * it allows negative stock, keeps the per-location level and average cost, and posts the stock value.
   */
  async move(tx: Tx, moves: Move[]): Promise<Moved[]> {
    const real = moves.filter((m) => m.qty !== 0);
    if (!real.length) return [];
    const { companyId, userId } = CompanyContext.require();
    const info = await this.lockVariants(tx, real.map((m) => m.variantId));
    const levels = await this.levels(tx, info);
    const net = new Map<string, number>();
    for (const m of real) net.set(m.variantId, (net.get(m.variantId) ?? 0) + m.qty);
    for (const [id, delta] of net) {
      const left = levels.get(id)!.reduce((s, l) => s + l.onHand - l.reserved, 0);
      const { product } = info.get(id)!;
      if (delta < 0 && left + delta < 0 && !product.allowNegativeStock)
        throw new AppError('conflict', `Only ${Math.max(0, left)} ${product.name} in stock.`);
    }
    const done: Moved[] = [];
    const received = new Set<string>();
    for (const asked of real) {
      const mine = levels.get(asked.variantId)!;
      const { product } = info.get(asked.variantId)!;
      for (const m of await this.place(tx, asked, mine)) {
        const level = await this.level(tx, mine, m.variantId, m.locationId, product.cost);
        if (asked.locationId && m.qty < 0 && level.onHand + m.qty < 0 && !product.allowNegativeStock)
          throw new AppError('conflict', `Only ${Math.max(0, level.onHand)} ${product.name} at this location.`);
        const unitCost = m.qty > 0 ? (m.unitCost ?? (level.avgCost || product.cost)) : level.avgCost;
        level.avgCost = m.qty > 0 ? averageCost(level.onHand, level.avgCost, m.qty, unitCost) : level.avgCost;
        level.onHand += m.qty;
        await tx.update(stockLevels).set({ onHand: level.onHand, avgCost: level.avgCost }).where(eq(stockLevels.id, level.id));
        const moved = { ...m, unitCost };
        await this.track(tx, moved);
        done.push(moved);
        if (m.reason === 'receive') received.add(product.id);
      }
    }
    await tx.insert(stockMovements).values(
      done.map((m) => ({
        companyId,
        createdBy: userId,
        variantId: m.variantId,
        locationId: m.locationId,
        unitCost: m.unitCost,
        qty: m.qty,
        reason: m.reason,
        sourceType: m.source?.type,
        sourceId: m.source?.id,
        note: m.note,
        byId: m.byId ?? userId,
      })),
    );
    const values = new Map<string, { reason: StockMovement['reason']; source: { type: string; id: string }; value: bigint }>();
    for (const m of done) {
      const source = m.source ?? { type: 'stock', id: m.variantId };
      const key = `${m.reason}:${source.id}`;
      const entry = values.get(key) ?? { reason: m.reason, source, value: 0n };
      entry.value += BigInt(m.qty) * m.unitCost;
      values.set(key, entry);
    }
    for (const v of values.values()) await this.post(tx, v.reason, v.source, v.value);
    // The product's cost follows what was actually paid.
    for (const productId of received) {
      const all = await tx.select({ onHand: stockLevels.onHand, avgCost: stockLevels.avgCost }).from(stockLevels).innerJoin(variants, eq(variants.id, stockLevels.variantId)).where(eq(variants.productId, productId));
      const units = all.reduce((s, l) => s + Math.max(0, l.onHand), 0);
      const value = all.reduce((s, l) => s + BigInt(Math.max(0, l.onHand)) * l.avgCost, 0n);
      if (units && value) await tx.update(products).set({ cost: (value + BigInt(units) / 2n) / BigInt(units) }).where(eq(products.id, productId));
    }
    return done;
  }
}
