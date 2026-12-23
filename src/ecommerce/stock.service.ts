import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, lte, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { products, variants } from '../database/schema/ecommerce.js';
import { locations } from '../database/schema/locations.js';
import { batches, serials, stockCountLines, stockCounts, stockLevels, stockTransferLines, stockTransfers } from '../database/schema/stock.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { allow, found, seesCost, tenant } from './access.js';
import { StockRepository } from './stock.repository.js';
import type * as s from './stock.schemas.js';
import { view } from './views.js';

type Transfer = typeof stockTransfers.$inferSelect;
type Count = typeof stockCounts.$inferSelect;

/** Levels, reorder points, transfers, counts, batches and serials. Movements go through StockRepository. */
@Injectable()
export class StockService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly stock: StockRepository,
  ) {}

  private record(entity: string, row: { id: string; ref: string }, summary: string) {
    return this.audit.record({ action: 'update', entity, entityId: row.id, entityRef: row.ref, summary, module: 'ecommerce' });
  }

  private async location(tx: Tx, id: string) {
    const [l] = await tx.select().from(locations).where(eq(locations.id, id));
    if (!l || l.archivedAt) throw new AppError('not-found', 'Location not found.');
    return l;
  }

  private levelRows(tx: Tx, where: ReturnType<typeof and>) {
    return tx
      .select({ level: stockLevels, sku: variants.sku, product: products.name, lowStockAt: products.lowStockAt, location: locations.name })
      .from(stockLevels)
      .innerJoin(variants, eq(variants.id, stockLevels.variantId))
      .innerJoin(products, eq(products.id, variants.productId))
      .innerJoin(locations, eq(locations.id, stockLevels.locationId))
      .where(where)
      .orderBy(asc(products.name), asc(locations.name));
  }

  levels(user: SessionUser, q: z.output<typeof s.levelsQuery>) {
    return this.tx.withTx(async (tx) => {
      const rows = await this.levelRows(tx, and(q.locationId ? eq(stockLevels.locationId, q.locationId) : undefined, q.variantId ? eq(stockLevels.variantId, q.variantId) : undefined));
      const cost = seesCost(user);
      // shortcut: unpaged; page it past a few thousand variant/location pairs.
      return { items: rows.map(({ level, ...r }) => ({ ...view(level), ...r, avgCost: cost ? level.avgCost : undefined })) };
    });
  }

  /** Levels at or under their reorder point (the product's low-stock mark when none is set). */
  reorder() {
    return this.tx.withTx(async (tx) => {
      const free = sql`${stockLevels.onHand} - ${stockLevels.reserved}`;
      const rows = await this.levelRows(tx, and(eq(products.status, 'active'), sql`${free} <= coalesce(${stockLevels.reorderPoint}, ${products.lowStockAt})`));
      return {
        items: rows.map(({ level, ...r }) => {
          const point = level.reorderPoint ?? r.lowStockAt;
          const left = level.onHand - level.reserved;
          return { variantId: level.variantId, locationId: level.locationId, ...r, available: left, reorderPoint: point, suggestedQty: level.reorderQty ?? Math.max(1, point * 2 - left) };
        }),
      };
    });
  }

  setReorder(user: SessionUser, input: z.output<typeof s.reorderBody>) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const info = await this.stock.lockVariants(tx, [input.variantId]);
      await this.stock.levels(tx, info);
      await this.location(tx, input.locationId);
      const set = { reorderPoint: input.reorderPoint, reorderQty: input.reorderQty };
      const [row] = await tx
        .insert(stockLevels)
        .values({ ...tenant(), variantId: input.variantId, locationId: input.locationId, ...set })
        .onConflictDoUpdate({ target: [stockLevels.variantId, stockLevels.locationId], set })
        .returning();
      await this.audit.record({ action: 'update', entity: 'stock-level', entityId: row.id, summary: 'Reorder point changed', module: 'ecommerce' });
      return view(row);
    });
  }

  private async transferView(tx: Tx, t: Transfer) {
    const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, t.id));
    return { ...view(t), lines: lines.map(view) };
  }

  private async transfer(tx: Tx, ref: string, status: Transfer['status']) {
    const [row] = await tx.select().from(stockTransfers).where(eq(stockTransfers.ref, ref)).for('update');
    const t = found(row, `Transfer ${ref}`);
    if (t.status !== status) throw new AppError('conflict', `${ref} is ${t.status}.`);
    return t;
  }

  private async saveTransfer(tx: Tx, t: Transfer, set: Partial<Transfer>, summary: string) {
    const [next] = await tx.update(stockTransfers).set({ ...set, version: t.version + 1 }).where(eq(stockTransfers.id, t.id)).returning();
    await this.record('stock-transfer', t, summary);
    return this.transferView(tx, next);
  }

  transfers() {
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(stockTransfers).orderBy(desc(stockTransfers.createdAt)).limit(100);
      return { items: await Promise.all(rows.map((t) => this.transferView(tx, t))) };
    });
  }

  requestTransfer(user: SessionUser, input: z.output<typeof s.transferBody>) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      await this.location(tx, input.fromId);
      await this.location(tx, input.toId);
      if (new Set(input.lines.map((l) => l.variantId)).size !== input.lines.length) throw new AppError('invalid', 'List each item once.');
      await this.stock.lockVariants(tx, input.lines.map((l) => l.variantId));
      const t = tenant();
      const ref = await this.numbering.next(tx, t.companyId, 'stock-transfer');
      const [row] = await tx.insert(stockTransfers).values({ ...t, ref, fromId: input.fromId, toId: input.toId, note: input.note }).returning();
      await tx.insert(stockTransferLines).values(input.lines.map((l) => ({ ...t, transferId: row.id, ...l })));
      await this.record('stock-transfer', row, `Requested transfer ${ref}`);
      return this.transferView(tx, row);
    });
  }

  dispatch(user: SessionUser, ref: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const t = await this.transfer(tx, ref, 'requested');
      const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, t.id));
      const moved = await this.stock.move(
        tx,
        lines.map((l) => ({ variantId: l.variantId, qty: -l.qty, reason: 'transfer' as const, locationId: t.fromId, source: { type: 'transfer' as const, id: t.id } })),
      );
      for (const l of lines) await tx.update(stockTransferLines).set({ unitCost: moved.find((m) => m.variantId === l.variantId)!.unitCost }).where(eq(stockTransferLines.id, l.id));
      return this.saveTransfer(tx, t, { status: 'dispatched', dispatchedAt: this.clock.now() }, `Dispatched ${ref}`);
    });
  }

  /** Lines not listed arrived in full; anything short is written off at the destination. */
  receive(user: SessionUser, ref: string, input: z.output<typeof s.receiveTransferBody>) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const t = await this.transfer(tx, ref, 'dispatched');
      const lines = await tx.select().from(stockTransferLines).where(eq(stockTransferLines.transferId, t.id));
      const source = { type: 'transfer' as const, id: t.id };
      const short: { variantId: string; qty: number }[] = [];
      for (const l of lines) {
        const received = input.lines.find((x) => x.variantId === l.variantId)?.received ?? l.qty;
        if (received > l.qty) throw new AppError('invalid', "You can't receive more than was sent.");
        if (received < l.qty) short.push({ variantId: l.variantId, qty: l.qty - received });
        await tx.update(stockTransferLines).set({ receivedQty: received }).where(eq(stockTransferLines.id, l.id));
      }
      await this.stock.move(tx, lines.map((l) => ({ variantId: l.variantId, qty: l.qty, reason: 'transfer' as const, locationId: t.toId, unitCost: l.unitCost ?? undefined, source })));
      await this.stock.move(tx, short.map((l) => ({ variantId: l.variantId, qty: -l.qty, reason: 'write-off' as const, locationId: t.toId, source, note: `Short on ${ref}` })));
      return this.saveTransfer(tx, t, { status: 'received', receivedAt: this.clock.now() }, `Received ${ref}`);
    });
  }

  cancelTransfer(user: SessionUser, ref: string) {
    allow(user);
    return this.tx.withTx(async (tx) => this.saveTransfer(tx, await this.transfer(tx, ref, 'requested'), { status: 'cancelled' }, `Cancelled ${ref}`));
  }

  private async countView(tx: Tx, c: Count) {
    const lines = await tx.select().from(stockCountLines).where(eq(stockCountLines.countId, c.id));
    return { ...view(c), lines: lines.map((l) => ({ ...view(l), variance: l.counted === null || l.expected === null ? null : l.counted - l.expected })) };
  }

  private async count(tx: Tx, ref: string, ...from: Count['status'][]) {
    const [row] = await tx.select().from(stockCounts).where(eq(stockCounts.ref, ref)).for('update');
    const c = found(row, `Count ${ref}`);
    if (!from.includes(c.status)) throw new AppError('conflict', `${ref} is ${c.status}.`);
    return c;
  }

  private async saveCount(tx: Tx, c: Count, set: Partial<Count>, summary: string) {
    const [next] = await tx.update(stockCounts).set({ ...set, version: c.version + 1 }).where(eq(stockCounts.id, c.id)).returning();
    await this.record('stock-count', c, summary);
    return this.countView(tx, next);
  }

  counts() {
    return this.tx.withTx(async (tx) => ({ items: (await tx.select().from(stockCounts).orderBy(desc(stockCounts.createdAt)).limit(100)).map(view) }));
  }

  getCount(ref: string) {
    return this.tx.withTx(async (tx) => this.countView(tx, found((await tx.select().from(stockCounts).where(eq(stockCounts.ref, ref)))[0], `Count ${ref}`)));
  }

  /** Without a variant list, everything with a level at the location is counted. */
  planCount(user: SessionUser, input: z.output<typeof s.countBody>) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      await this.location(tx, input.locationId);
      const ids = input.variantIds ?? (await tx.select({ id: stockLevels.variantId }).from(stockLevels).where(eq(stockLevels.locationId, input.locationId))).map((r) => r.id);
      if (!ids.length) throw new AppError('invalid', 'There is nothing to count at this location.');
      await this.stock.lockVariants(tx, ids);
      const t = tenant();
      const ref = await this.numbering.next(tx, t.companyId, 'stock-count');
      const [c] = await tx.insert(stockCounts).values({ ...t, ref, locationId: input.locationId, note: input.note }).returning();
      await tx.insert(stockCountLines).values([...new Set(ids)].map((variantId) => ({ ...t, countId: c.id, variantId })));
      await this.record('stock-count', c, `Planned count ${ref}`);
      return this.countView(tx, c);
    });
  }

  startCount(user: SessionUser, ref: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const c = await this.count(tx, ref, 'planned');
      const lines = await tx.select().from(stockCountLines).where(eq(stockCountLines.countId, c.id));
      await this.stock.levels(tx, await this.stock.lockVariants(tx, lines.map((l) => l.variantId)));
      const here = await tx.select().from(stockLevels).where(and(eq(stockLevels.locationId, c.locationId), inArray(stockLevels.variantId, lines.map((l) => l.variantId))));
      for (const l of lines) await tx.update(stockCountLines).set({ expected: here.find((h) => h.variantId === l.variantId)?.onHand ?? 0 }).where(eq(stockCountLines.id, l.id));
      return this.saveCount(tx, c, { status: 'counting' }, `Started count ${ref}`);
    });
  }

  enterCount(user: SessionUser, ref: string, input: z.output<typeof s.countedBody>) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const c = await this.count(tx, ref, 'counting');
      for (const l of input.lines)
        await tx.update(stockCountLines).set({ counted: l.counted }).where(and(eq(stockCountLines.countId, c.id), eq(stockCountLines.variantId, l.variantId)));
      return this.countView(tx, c);
    });
  }

  submitCount(user: SessionUser, ref: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const c = await this.count(tx, ref, 'counting');
      const lines = await tx.select().from(stockCountLines).where(eq(stockCountLines.countId, c.id));
      if (lines.some((l) => l.counted === null)) throw new AppError('invalid', 'Count every line first.');
      return this.saveCount(tx, c, { status: 'variance' }, `Submitted count ${ref}`);
    });
  }

  /** Posts the difference (not the absolute figure), so sales made during the count survive. */
  approveCount(user: SessionUser, ref: string) {
    allow(user, 'approve');
    return this.tx.withTx(async (tx) => {
      const c = await this.count(tx, ref, 'variance');
      const lines = await tx.select().from(stockCountLines).where(eq(stockCountLines.countId, c.id));
      await this.stock.move(
        tx,
        lines.map((l) => ({ variantId: l.variantId, qty: l.counted! - l.expected!, reason: 'adjust' as const, locationId: c.locationId, source: { type: 'count' as const, id: c.id }, note: `Count ${ref}` })),
      );
      return this.saveCount(tx, c, { status: 'posted', approvedById: user.userId, postedAt: this.clock.now() }, `Approved count ${ref}`);
    });
  }

  cancelCount(user: SessionUser, ref: string) {
    allow(user);
    return this.tx.withTx(async (tx) => this.saveCount(tx, await this.count(tx, ref, 'planned', 'counting', 'variance'), { status: 'cancelled' }, `Cancelled count ${ref}`));
  }

  expiring(q: z.output<typeof s.expiryQuery>) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select()
        .from(batches)
        .where(and(sql`${batches.qty} > 0`, q.before ? lte(batches.expiresOn, q.before) : undefined, q.variantId ? eq(batches.variantId, q.variantId) : undefined))
        .orderBy(asc(batches.expiresOn))
        .limit(500);
      return { items: rows.map(view) };
    });
  }

  serialList(q: z.output<typeof s.serialQuery>) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select()
        .from(serials)
        .where(and(q.variantId ? eq(serials.variantId, q.variantId) : undefined, q.serial ? eq(serials.serial, q.serial) : undefined))
        .orderBy(desc(serials.createdAt))
        .limit(500);
      return { items: rows.map(view) };
    });
  }
}
