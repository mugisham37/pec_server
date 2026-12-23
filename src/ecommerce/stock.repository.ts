import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { orderLines, orders, products, purchaseOrderLines, purchaseOrders, stockMovements, variants } from '../database/schema/ecommerce.js';
import type { StockMovement } from '../domain/ecommerce.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import { RESERVING } from './ecommerce.rules.js';

export type Move = {
  variantId: string;
  qty: number;
  reason: StockMovement['reason'];
  source?: { type: NonNullable<StockMovement['source']>['type']; id: string };
  note?: string;
  byId?: string;
};
export type Stock = { available: number; reserved: number; incoming: number; po?: { ref: string; due: string } };

@Injectable()
export class StockRepository {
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

  /**
   * The only writer of stock movements: locks the variants and refuses to take a product below zero
   * unless it allows negative stock.
   */
  async move(tx: Tx, moves: Move[]) {
    const real = moves.filter((m) => m.qty !== 0);
    if (!real.length) return;
    const { companyId, userId } = CompanyContext.require();
    const info = await this.lockVariants(tx, real.map((m) => m.variantId));
    const free = await this.available(tx, [...info.keys()]);
    const net = new Map<string, number>();
    for (const m of real) net.set(m.variantId, (net.get(m.variantId) ?? 0) + m.qty);
    for (const [id, delta] of net) {
      const left = free.get(id) ?? 0;
      const { product } = info.get(id)!;
      if (delta < 0 && left + delta < 0 && !product.allowNegativeStock)
        throw new AppError('conflict', `Only ${Math.max(0, left)} ${product.name} in stock.`);
    }
    await tx.insert(stockMovements).values(
      real.map((m) => ({
        companyId,
        createdBy: userId,
        variantId: m.variantId,
        qty: m.qty,
        reason: m.reason,
        sourceType: m.source?.type,
        sourceId: m.source?.id,
        note: m.note,
        byId: m.byId ?? userId,
      })),
    );
  }
}
