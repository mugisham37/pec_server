import { Injectable } from '@nestjs/common';
import { eq, inArray } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { customers, orderLines, orders, products, returns, variants } from '../database/schema/ecommerce.js';
import { totalOf, vatOf } from './ecommerce.rules.js';
import { view } from './views.js';

export type Order = typeof orders.$inferSelect;
const STEP = { draft: 0, pending: 0, confirmed: 1, processing: 2, dispatched: 3, delivered: 4, returned: 4, cancelled: 0 } as const;

@Injectable()
export class OrdersRepository {
  /** Lines with product names (and unit cost, for COGS). */
  lines(tx: Tx, orderIds: string[]) {
    if (!orderIds.length) return Promise.resolve([]);
    return tx
      .select({ line: orderLines, sku: variants.sku, options: variants.options, productId: products.id, productName: products.name, category: products.category, image: products.image, cost: products.cost })
      .from(orderLines)
      .innerJoin(variants, eq(variants.id, orderLines.variantId))
      .innerJoin(products, eq(products.id, variants.productId))
      .where(inArray(orderLines.orderId, orderIds))
      .orderBy(orderLines.id);
  }

  async plainLines(tx: Tx, order: Order) {
    const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, order.id)).orderBy(orderLines.id);
    return { lines, discount: order.discount, deliveryFee: order.deliveryFee };
  }

  async views(tx: Tx, rows: Order[]) {
    const ids = rows.map((o) => o.id);
    const lines = await this.lines(tx, ids);
    const customerIds = rows.flatMap((o) => (o.customerId ? [o.customerId] : []));
    const people = customerIds.length ? await tx.select().from(customers).where(inArray(customers.id, customerIds)) : [];
    const back = ids.length ? await tx.select().from(returns).where(inArray(returns.orderId, ids)) : [];
    return rows.map((o) => {
      const mine = lines.filter((l) => l.line.orderId === o.id);
      const money = { lines: mine.map((l) => l.line), discount: o.discount, deliveryFee: o.deliveryFee };
      const customer = people.find((c) => c.id === o.customerId);
      return {
        order: view(o),
        items: mine.map((l) => ({ line: view(l.line), productId: l.productId, productName: l.productName, category: l.category, image: l.image, sku: l.sku, variantLabel: Object.values(l.options as Record<string, string>).join(' · ') })),
        customer: customer && view(customer),
        total: totalOf(money),
        vat: vatOf(money),
        units: mine.reduce((s, l) => s + l.line.qty, 0),
        step: STEP[o.status],
        delayed: o.status === 'dispatched' && !!(o.delayNote || o.wasEta),
        returns: back.filter((r) => r.orderId === o.id).map(view),
      };
    });
  }
}
