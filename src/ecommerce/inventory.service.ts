import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, eq, sql, ilike, or, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { products, stockAdjustments } from '../database/schema/ecommerce.js';
import { STOCK_WRITE_OFF_THRESHOLD } from '../domain/rules.js';
import { ApprovalHandlerRegistry } from '../shared/approvals/handlers.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { csv } from '../shared/pagination.js';
import { AppError } from '../shared/errors.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { allow, DEPT, found, seesCost, tenant } from './access.js';
import { RESERVING } from './ecommerce.rules.js';
import type { adjustBody, inventoryQuery } from './ecommerce.schemas.js';
import { productAvailable, ProductsService } from './products.service.js';
import { StockRepository } from './stock.repository.js';
import { view } from './views.js';
import { keyset, like } from '../real-estate/keyset.js';

const UNDO_HOURS = 24;

@Injectable()
export class InventoryService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly stock: StockRepository,
    private readonly productsService: ProductsService,
    private readonly approvalsService: ApprovalsService,
    private readonly handlers: ApprovalHandlerRegistry,
  ) {}

  onModuleInit() {
    const decide = async (tx: Tx, adjustmentId: string, approved: boolean) => {
      const [a] = await tx.select().from(stockAdjustments).where(eq(stockAdjustments.id, adjustmentId)).for('update');
      if (a?.status !== 'pending-approval') return;
      // Refused (409) when the stock was sold in the meantime; the approval then stays open.
      if (approved)
        await this.stock.move(tx, [
          { variantId: a.variantId, qty: a.delta, reason: 'write-off', source: { type: 'adjustment', id: a.id }, note: a.note ?? undefined, byId: a.createdBy ?? undefined },
        ]);
      await tx.update(stockAdjustments).set({ status: approved ? 'posted' : 'rejected', version: a.version + 1 }).where(eq(stockAdjustments.id, a.id));
    };
    this.handlers.register({ type: 'stock-write-off', onApproved: (tx, id) => decide(tx, id, true), onRejected: (tx, id) => decide(tx, id, false) });
  }

  /** Header figures over active products, aggregated in SQL. */
  private async kpis(tx: Tx, cost: boolean) {
    const month = this.clock.today().slice(0, 7);
    const [{ writeOffs }] = await tx
      .select({ writeOffs: sql<string>`coalesce(sum(${stockAdjustments.cost}), 0)` })
      .from(stockAdjustments)
      .where(
        and(eq(stockAdjustments.status, 'posted'), sql`${stockAdjustments.delta} < 0`, sql`to_char(${stockAdjustments.createdAt} at time zone 'Africa/Kigali', 'YYYY-MM') = ${month}`),
      );
    // Same figures as `productStock` and `reorderQty`, per active product.
    const result = await tx.execute(sql`
      with free as (
        select v.product_id as id, sum(m.qty) as qty from ecommerce.stock_movements m join ecommerce.variants v on v.id = m.variant_id group by 1
      ), held as (
        select v.product_id as id, sum(l.qty) as qty from ecommerce.order_lines l
        join ecommerce.orders o on o.id = l.order_id join ecommerce.variants v on v.id = l.variant_id
        where o.status in (${sql.join(RESERVING.map((r) => sql`${r}`), sql`, `)}) and o.reserved group by 1
      ), coming as (
        select v.product_id as id, sum(greatest(l.qty - l.received_qty - l.damaged_qty, 0)) as qty from ecommerce.purchase_order_lines l
        join ecommerce.purchase_orders po on po.id = l.purchase_order_id join ecommerce.variants v on v.id = l.variant_id
        where po.status = 'sent' or (po.status = 'partially-received' and po.back_order) group by 1
      ), stock as (
        select p.cost, p.low_stock_at, coalesce(p.max_stock, p.low_stock_at * 4) as max_stock,
          coalesce(free.qty, 0) as available, coalesce(free.qty, 0) + coalesce(held.qty, 0) as on_hand, coalesce(coming.qty, 0) as incoming
        from ecommerce.products p left join free on free.id = p.id left join held on held.id = p.id left join coming on coming.id = p.id
        where p.status = 'active'
      )
      select count(*) filter (where available > 0 and available <= low_stock_at) as low,
        count(*) filter (where available <= 0) as out,
        count(*) filter (where on_hand > max_stock) as overstock,
        coalesce(sum(cost * on_hand), 0) as value,
        coalesce(sum(greatest(low_stock_at, max_stock - greatest(available, 0) - incoming) * cost) filter (where available <= 0 or available <= low_stock_at), 0) as reorder_value
      from stock`);
    const row = (result as unknown as { rows: Record<'low' | 'out' | 'overstock' | 'value' | 'reorder_value', string>[] }).rows[0]!;
    const counts = { low: Number(row.low), out: Number(row.out), overstock: Number(row.overstock) };
    return cost ? { ...counts, value: BigInt(row.value), writeOffs: BigInt(writeOffs), reorderValue: BigInt(row.reorder_value) } : counts;
  }

  get(user: SessionUser, q: z.output<typeof inventoryQuery>) {
    return this.tx.withTx(async (tx) => {
      const cost = seesCost(user);
      const held = sql`coalesce((select sum(l.qty) from ecommerce.order_lines l join ecommerce.orders o on o.id = l.order_id join ecommerce.variants v on v.id = l.variant_id
        where v.product_id = ${products.id} and o.reserved and o.status in (${sql.join(RESERVING.map((r) => sql`${r}`), sql`, `)})), 0)`;
      const k = keyset(q, { added: products.id, name: products.name, sku: products.sku, stock: productAvailable, gap: sql`(${productAvailable} - ${products.lowStockAt})` }, '-added', products.id);
      const needle = q.q ? like(q.q) : undefined;
      // Same states as the header figures.
      const is = {
        all: undefined,
        out: sql`${productAvailable} <= 0`,
        low: sql`${productAvailable} > 0 and ${productAvailable} <= ${products.lowStockAt}`,
        overstock: sql`${productAvailable} + ${held} > coalesce(${products.maxStock}, ${products.lowStockAt} * 4)`,
      };
      const categories = csv(q.category);
      const suppliers = csv(q.supplier);
      const base = and(
        q.tab ? eq(products.status, 'active') : undefined,
        categories ? sql`${products.category}::text in (${sql.join(categories.map((c) => sql`${c}`), sql`, `)})` : undefined,
        suppliers ? sql`${products.supplierId}::text in (${sql.join(suppliers.map((c) => sql`${c}`), sql`, `)})` : undefined,
        needle ? or(ilike(products.name, needle), ilike(products.sku, needle), ilike(products.barcode, needle)) : undefined,
      );
      const where = and(base, q.state && is[q.state], q.tab && is[q.tab]);
      const count = (filter?: SQL) => sql<number>`count(*) filter (where ${filter ?? sql`true`})`.mapWith(Number);
      const [counts] = await tx.select({ all: count(), low: count(is.low), out: count(is.out), overstock: count(is.overstock) }).from(products).where(base);
      const [{ active }] = await tx.select({ active: count() }).from(products).where(eq(products.status, 'active'));
      const rows = await tx.select({ row: products, id: products.id, key: k.key }).from(products).where(and(where, k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const [{ total }] = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(products).where(where);
      const page = k.page(rows, q.limit);
      const pending = await tx.select().from(stockAdjustments).where(eq(stockAdjustments.status, 'pending-approval'));
      return {
        nextCursor: page.nextCursor,
        total,
        counts,
        active,
        items: await this.productsService.withStock(tx, page.items.map((r) => r.row), cost),
        kpis: await this.kpis(tx, cost),
        recent: await this.productsService.movements(tx, undefined, 80),
        pending: pending.map((a) => this.redact(a, cost)),
        seesCost: cost,
      };
    });
  }

  private redact(a: typeof stockAdjustments.$inferSelect, cost: boolean) {
    const { cost: c, ...rest } = view(a);
    return cost ? { ...rest, cost: c } : rest;
  }

  /**
   * Removals post as write-offs at cost; above the threshold they wait for approval and stock
   * doesn't move until approved. "Set" takes the counted on-hand quantity.
   */
  adjust(user: SessionUser, input: z.output<typeof adjustBody>) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const { product } = (await this.stock.lockVariants(tx, [input.variantId])).get(input.variantId)!;
      const { available, reserved } = (await this.stock.position(tx, [input.variantId])).get(input.variantId)!;
      if (input.expectedAvailable !== undefined && input.expectedAvailable !== available)
        throw new AppError('conflict', `Stock changed since you opened this (now ${available}). Review and try again.`);
      if (input.mode !== 'set' && input.qty < 1) throw new AppError('invalid', 'Enter a quantity of 1 or more.');
      if (input.reason === 'other' && !input.note) throw new AppError('invalid', "Add a note for 'Other'.");
      const delta = input.mode === 'remove' ? -input.qty : input.mode === 'add' ? input.qty : input.qty - (available + reserved);
      if (delta === 0) throw new AppError('invalid', "The count matches what's on hand. Nothing to adjust.");
      if (delta < 0 && -delta > available)
        throw new AppError('invalid', `You can't remove more than ${available} available${reserved ? ` (${reserved} more are reserved for orders)` : ''}.`);
      const cost = delta < 0 ? product.cost * BigInt(-delta) : 0n;
      const needsApproval = cost > BigInt(STOCK_WRITE_OFF_THRESHOLD);
      const t = tenant();
      const ref = await this.numbering.next(tx, t.companyId, 'stock-adjustment');
      const [adj] = await tx
        .insert(stockAdjustments)
        .values({
          ...t,
          ref,
          variantId: input.variantId,
          mode: input.mode,
          delta,
          reason: input.reason,
          note: input.note || null,
          cost,
          status: needsApproval ? 'pending-approval' : 'posted',
          hasPhoto: input.hasPhoto ?? false,
        })
        .returning();
      let applied = !needsApproval;
      if (needsApproval) {
        const { route } = await this.approvalsService.submit(tx, {
          subjectType: 'stock-write-off',
          subjectId: adj.id,
          subjectRef: ref,
          title: `Write off ${-delta} × ${product.name}`,
          amount: cost,
          departmentId: DEPT,
          requesterId: user.userId,
        });
        if (!route.length) {
          applied = true;
          await tx.update(stockAdjustments).set({ status: 'posted' }).where(eq(stockAdjustments.id, adj.id));
          adj.status = 'posted';
        }
      }
      if (applied)
        await this.stock.move(tx, [
          { variantId: input.variantId, qty: delta, reason: delta < 0 ? 'write-off' : 'adjust', source: { type: 'adjustment', id: adj.id }, note: input.note || undefined },
        ]);
      await this.audit.record({
        action: 'create',
        entity: 'adjustment',
        entityId: adj.id,
        entityRef: ref,
        summary: `${applied ? 'Adjusted' : 'Asked to adjust'} ${product.name} by ${delta > 0 ? '+' : ''}${delta}`,
      });
      const before = available + reserved;
      return {
        adjustment: this.redact(adj, seesCost(user)),
        applied,
        before,
        after: before + delta,
        availableAfter: available + delta,
        belowReorder: applied && available + delta <= product.lowStockAt,
      };
    });
  }

  /** A posted adjustment gets a reversing movement; a pending one is withdrawn. */
  reverse(user: SessionUser, ref: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(stockAdjustments).where(eq(stockAdjustments.ref, ref)).for('update');
      const a = found(row, `Adjustment ${ref}`);
      const fresh = this.clock.now().getTime() - a.createdAt.getTime() <= UNDO_HOURS * 3_600_000;
      if (a.status === 'pending-approval') await this.approvalsService.cancel(tx, 'stock-write-off', a.id);
      else if (a.status === 'posted' && fresh)
        await this.stock.move(tx, [{ variantId: a.variantId, qty: -a.delta, reason: 'adjust', source: { type: 'adjustment', id: a.id }, note: `Undo ${a.ref}` }]);
      else throw new AppError('conflict', "This adjustment can't be undone any more.");
      const [next] = await tx.update(stockAdjustments).set({ status: 'reversed', version: a.version + 1 }).where(eq(stockAdjustments.id, a.id)).returning();
      await this.audit.record({ action: 'update', entity: 'adjustment', entityId: a.id, entityRef: a.ref, summary: `Undid ${a.ref}` });
      return this.redact(next, seesCost(user));
    });
  }
}
