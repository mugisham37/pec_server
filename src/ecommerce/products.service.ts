import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { orderLines, orders, products, purchaseOrderLines, purchaseOrders, stockAdjustments, stockMovements, suppliers, variants } from '../database/schema/ecommerce.js';
import { approvals } from '../database/schema/operations.js';
import { users } from '../database/schema/identity.js';
import { returns } from '../database/schema/ecommerce.js';
import { addDays } from '../domain/dates.js';
import { ApprovalHandlerRegistry } from '../shared/approvals/handlers.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { toPage } from '../shared/pagination.js';
import { SearchService } from '../shared/search/search.service.js';
import { allow, assertVersion, DEPT, found, seesCost, tenant, UNDO_MINUTES } from './access.js';
import { slugify, stockState } from './ecommerce.rules.js';
import type { createProductBody, productsQuery, updateProductBody } from './ecommerce.schemas.js';
import { StockRepository, type Stock } from './stock.repository.js';
import { view } from './views.js';
import { keyset, like } from '../real-estate/keyset.js';

type Product = typeof products.$inferSelect;
type Variant = typeof variants.$inferSelect;
type CreateProduct = z.output<typeof createProductBody>;
type UpdateProduct = z.output<typeof updateProductBody>;
const SKU_CODE = { electronics: 'EL', 'home-kitchen': 'HK', beauty: 'BT', fashion: 'FA', groceries: 'GR' } as const;
const MONEY_FIELDS = ['price', 'cost'];

/** Free stock of a whole product, for filtering in SQL. */
export const productAvailable = sql<number>`coalesce((select sum(m.qty) from ecommerce.stock_movements m join ecommerce.variants v on v.id = m.variant_id where v.product_id = ${products.id}), 0)`;

export function productStock(p: Product, variantsOf: Variant[], position: Map<string, Stock>) {
  const sum = (k: 'available' | 'reserved' | 'incoming') => variantsOf.reduce((s, v) => s + (position.get(v.id)?.[k] ?? 0), 0);
  const incomingPo = variantsOf.flatMap((v) => position.get(v.id)?.po ?? []).sort((a, b) => a.due.localeCompare(b.due))[0];
  const available = sum('available');
  const reserved = sum('reserved');
  return { onHand: available + reserved, available, reserved, incoming: sum('incoming'), incomingPo, state: stockState(available, p.lowStockAt), value: p.cost * BigInt(available + reserved) };
}

@Injectable()
export class ProductsService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly search: SearchService,
    private readonly stock: StockRepository,
    private readonly approvalsService: ApprovalsService,
    private readonly handlers: ApprovalHandlerRegistry,
  ) {}

  onModuleInit() {
    const decide = async (tx: Tx, productId: string, apply: boolean) => {
      const [p] = await tx.select().from(products).where(eq(products.id, productId)).for('update');
      if (!p?.pendingPrice) return;
      await tx
        .update(products)
        .set({ ...(apply && { price: p.pendingPrice }), pendingPrice: null, version: p.version + 1 })
        .where(eq(products.id, productId));
    };
    this.handlers.register({ type: 'price-change', onApproved: (tx, id) => decide(tx, id, true), onRejected: (tx, id) => decide(tx, id, false) });
  }

  /** Stock position and variants for a set of products. */
  async withStock(tx: Tx, rows: Product[], cost: boolean) {
    const ids = rows.map((p) => p.id);
    const all = ids.length ? await tx.select().from(variants).where(inArray(variants.productId, ids)) : [];
    const position = await this.stock.position(tx, all.map((v) => v.id));
    const names = ids.length
      ? await tx.select({ id: suppliers.id, name: suppliers.name }).from(suppliers).where(inArray(suppliers.id, rows.map((p) => p.supplierId)))
      : [];
    return rows.map((p) => {
      const mine = all.filter((v) => v.productId === p.id);
      const { value, ...stock } = productStock(p, mine, position);
      return {
        product: this.redact(p, cost),
        ...stock,
        ...(cost && { value }),
        supplier: names.find((s) => s.id === p.supplierId)?.name ?? '',
        variants: mine.map((v) => ({ ...view(v), available: position.get(v.id)?.available ?? 0 })),
      };
    });
  }

  private redact(p: Product, cost: boolean) {
    const { cost: c, ...rest } = view(p);
    return cost ? { ...rest, cost: c } : rest;
  }

  /** Units and revenue per product for orders placed in [from, to]. */
  async sold(tx: Tx, productIds: string[], from: string, to: string) {
    if (!productIds.length) return new Map<string, { units: number; revenue: bigint }>();
    const rows = await tx
      .select({
        id: variants.productId,
        units: sql<number>`sum(${orderLines.qty})`.mapWith(Number),
        revenue: sql<string>`sum(${orderLines.unitPrice} * ${orderLines.qty} - ${orderLines.discount})`,
      })
      .from(orderLines)
      .innerJoin(orders, eq(orders.id, orderLines.orderId))
      .innerJoin(variants, eq(variants.id, orderLines.variantId))
      .where(
        and(
          inArray(variants.productId, productIds),
          sql`${orders.status} not in ('draft', 'cancelled')`,
          sql`(${orders.placedAt} at time zone 'Africa/Kigali')::date between ${from}::date and ${to}::date`,
        ),
      )
      .groupBy(variants.productId);
    return new Map(rows.map((r) => [r.id, { units: r.units, revenue: BigInt(r.revenue) }]));
  }

  list(user: SessionUser, q: z.output<typeof productsQuery>) {
    return this.tx.withTx(async (tx) => {
      const cost = seesCost(user);
      const today = this.clock.today();
      const monthSold = sql`coalesce((select sum(l.qty) from ecommerce.order_lines l join ecommerce.orders o on o.id = l.order_id join ecommerce.variants v on v.id = l.variant_id
        where v.product_id = ${products.id} and o.status not in ('draft', 'cancelled') and (o.placed_at at time zone 'Africa/Kigali')::date between ${`${today.slice(0, 7)}-01`}::date and ${today}::date), 0)`;
      const state = { 'in-stock': sql`${productAvailable} > ${products.lowStockAt}`, low: sql`${productAvailable} > 0 and ${productAvailable} <= ${products.lowStockAt}`, out: sql`${productAvailable} <= 0` };
      // Everything but the category tab, so each tab can show its count.
      const base = and(
        q.supplierId ? eq(products.supplierId, q.supplierId) : undefined,
        q.supplier?.length ? inArray(products.supplierId, q.supplier) : undefined,
        q.q ? or(ilike(products.name, like(q.q)), ilike(products.sku, like(q.q)), ilike(products.barcode, like(q.q))) : undefined,
        q.stock?.length ? or(...q.stock.map((s) => state[s as keyof typeof state]).filter(Boolean)) : undefined,
      );
      const active = eq(products.status, 'active');
      const where = and(
        base,
        q.status ? eq(products.status, q.status) : undefined,
        q.category === 'archived' ? eq(products.status, 'archived') : q.category ? and(active, eq(products.category, q.category)) : q.status ? undefined : active,
      );
      // `margin` orders by cost, so it only exists for those who may see cost.
      const keys = { name: products.name, price: products.price, stock: productAvailable, sold: monthSold, ...(cost && { margin: sql`1 - ${products.cost}::numeric * 1.18 / ${products.price}` }) };
      const k = keyset(q, keys, '-sold', products.id);
      const rows = await tx.select({ row: products, id: products.id, key: k.key }).from(products).where(and(where, k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const paged = k.page(rows, q.limit);
      const page = { nextCursor: paged.nextCursor, items: paged.items.map((r) => r.row) };
      const n = sql<number>`count(*)`.mapWith(Number);
      const tabs = await tx.select({ category: products.category, status: products.status, n }).from(products).where(base).groupBy(products.category, products.status);
      const [summary] = await tx
        .select({ active: n, low: sql<number>`count(*) filter (where ${state.low})`.mapWith(Number), out: sql<number>`count(*) filter (where ${state.out})`.mapWith(Number), categories: sql<number>`count(distinct ${products.category})`.mapWith(Number) })
        .from(products)
        .where(active);
      const [{ total }] = await tx.select({ total: n }).from(products).where(where);
      const sold = await this.sold(tx, page.items.map((p) => p.id), `${today.slice(0, 7)}-01`, today);
      const items = await this.withStock(tx, page.items, cost);
      const counts: Record<string, number> = { all: 0, archived: 0 };
      for (const t of tabs) {
        if (t.status === 'archived') counts.archived += t.n;
        else {
          counts.all += t.n;
          counts[t.category] = (counts[t.category] ?? 0) + t.n;
        }
      }
      return { ...page, items: items.map((i) => ({ ...i, sold: sold.get(i.product.id)?.units ?? 0 })), total, counts, summary, seesCost: cost };
    });
  }

  private async bySku(tx: Tx, sku: string, lock = false) {
    const query = tx.select().from(products).where(eq(products.sku, sku));
    const [p] = lock ? await query.for('update') : await query;
    return found(p, `Product ${sku}`);
  }

  get(user: SessionUser, sku: string) {
    return this.tx.withTx(async (tx) => {
      const p = await this.bySku(tx, sku);
      const cost = seesCost(user);
      const [item] = await this.withStock(tx, [p], cost);
      const variantIds = item.variants.map((v) => v.id);
      const today = this.clock.today();
      const day = sql<string>`to_char(${orders.placedAt} at time zone 'Africa/Kigali', 'YYYY-MM-DD')`;
      const daily = await tx
        .select({ date: day, units: sql<number>`sum(${orderLines.qty})`.mapWith(Number) })
        .from(orderLines)
        .innerJoin(orders, eq(orders.id, orderLines.orderId))
        .where(and(inArray(orderLines.variantId, variantIds), sql`${orders.status} not in ('draft', 'cancelled')`, sql`${day} >= ${addDays(today, -29)}`))
        .groupBy(day);
      const sales = Array.from({ length: 30 }, (_, i) => {
        const date = addDays(today, i - 29);
        return { date, units: daily.find((d) => d.date === date)?.units ?? 0 };
      });
      const before = (await this.sold(tx, [p.id], addDays(today, -59), addDays(today, -30))).get(p.id);
      const current = (await this.sold(tx, [p.id], addDays(today, -29), today)).get(p.id);
      const [lastPo] = cost
        ? await tx
            .select({ unitCost: purchaseOrderLines.unitCost })
            .from(purchaseOrderLines)
            .innerJoin(purchaseOrders, eq(purchaseOrders.id, purchaseOrderLines.purchaseOrderId))
            .where(inArray(purchaseOrderLines.variantId, variantIds))
            .orderBy(desc(purchaseOrders.orderedAt), desc(purchaseOrders.id))
            .limit(1)
        : [];
      const [supplierRecord] = await tx.select().from(suppliers).where(eq(suppliers.id, p.supplierId));
      const [pending] = await tx
        .select({ id: approvals.id, amount: approvals.amount, requesterId: approvals.requesterId })
        .from(approvals)
        .where(and(eq(approvals.subjectType, 'price-change'), eq(approvals.subjectId, p.id), eq(approvals.status, 'pending')));
      return {
        ...item,
        supplierRecord: supplierRecord && view(supplierRecord),
        sales,
        units30: current?.units ?? 0,
        unitsPrev30: before?.units ?? 0,
        revenue30: current?.revenue ?? 0n,
        movements: await this.movements(tx, variantIds, 40),
        lastCost: lastPo?.unitCost,
        pendingApproval: pending,
        seesCost: cost,
      };
    });
  }

  /** Newest stock movements with the ref of what caused each one. */
  async movements(tx: Tx, variantIds: string[] | undefined, limit: number) {
    const src = stockMovements.sourceId;
    const rows = await tx
      .select({
        movement: stockMovements,
        product: { id: products.id, name: products.name, sku: products.sku },
        by: users.name,
        ref: sql<string | null>`coalesce(${orders.ref}, ${purchaseOrders.ref}, ${returns.ref}, ${stockAdjustments.ref})`,
        adjustReason: stockAdjustments.reason,
      })
      .from(stockMovements)
      .innerJoin(variants, eq(variants.id, stockMovements.variantId))
      .innerJoin(products, eq(products.id, variants.productId))
      .leftJoin(users, eq(users.id, stockMovements.byId))
      .leftJoin(orders, eq(orders.id, src))
      .leftJoin(purchaseOrders, eq(purchaseOrders.id, src))
      .leftJoin(returns, eq(returns.id, src))
      .leftJoin(stockAdjustments, eq(stockAdjustments.id, src))
      .where(variantIds ? inArray(stockMovements.variantId, variantIds) : undefined)
      .orderBy(desc(stockMovements.at), desc(stockMovements.id))
      .limit(limit);
    return rows.map(({ movement, ...r }) => ({ ...r, movement: view(movement) }));
  }

  /** `ownSku`: imports keep the SKU already on the shelf. */
  create(user: SessionUser, input: CreateProduct, ownSku?: string) {
    allow(user, 'create');
    return this.tx.withTx(async (tx) => {
      found((await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, input.supplierId)))[0], 'Supplier');
      const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(products);
      const words = input.name.replace(/[^A-Za-z ]/g, '').split(' ').filter(Boolean);
      const sku = ownSku ?? `${SKU_CODE[input.category]}-${((words[0]?.[0] ?? 'X') + (words[1]?.[0] ?? 'X')).toUpperCase()}-${String(n + 101).padStart(3, '0')}`;
      const { openingStock, variants: options, ...fields } = input;
      // A concurrent create collides on the unique sku and answers 409.
      const [p] = await tx
        .insert(products)
        .values({ ...fields, ...tenant(), sku, slug: `${slugify(input.name)}-${n + 1}`, maxStock: input.maxStock ?? Math.max(1, input.lowStockAt * 4) })
        .returning();
      const wanted = options?.length ? options : [{ options: {}, price: undefined, openingStock }];
      const made = await tx
        .insert(variants)
        .values(wanted.map((v, i) => ({ ...tenant(), productId: p.id, sku: wanted.length > 1 ? `${sku}-${i + 1}` : sku, options: v.options, price: v.price })))
        .returning();
      await this.stock.move(tx, made.map((v) => ({ variantId: v.id, qty: wanted[made.indexOf(v)].openingStock, reason: 'opening' as const })));
      await this.index(tx, p);
      await this.audit.record({ action: 'create', entity: 'product', entityId: p.id, entityRef: sku, summary: `Added ${p.name}` });
      return view(p);
    });
  }

  private index(tx: Tx, p: Product) {
    return this.search.index(tx, { entityType: 'product', entityId: p.id, title: p.name, body: p.sku, href: `/ecommerce/products/${p.sku}`, module: 'ecommerce', departmentId: DEPT });
  }

  /** A price change by shop staff waits for the store manager instead of saving. */
  update(user: SessionUser, sku: string, patch: UpdateProduct, ifMatch?: number) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const p = await this.bySku(tx, sku, true);
      assertVersion(p, ifMatch);
      if (patch.supplierId) found((await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.id, patch.supplierId)))[0], 'Supplier');
      const { price, ...rest } = patch;
      const priceChange = price !== undefined && price !== p.price;
      const needsApproval = priceChange && user.role === 'department-staff';
      const set: Partial<Product> = { ...rest, ...(priceChange && (needsApproval ? { pendingPrice: price } : { price, pendingPrice: null })) };
      const prev = Object.fromEntries(Object.keys(set).map((k) => [k, p[k as keyof Product]]));
      const [next] = await tx
        .update(products)
        .set({ ...set, undo: { at: this.clock.now().toISOString(), prev }, version: p.version + 1 })
        .where(eq(products.id, p.id))
        .returning();
      if (needsApproval) {
        await this.approvalsService.submit(tx, {
          subjectType: 'price-change',
          subjectId: p.id,
          subjectRef: p.sku,
          title: `Price change – ${p.name}: ${p.price} → ${price} RWF`,
          amount: price,
          departmentId: DEPT,
          requesterId: user.userId,
        });
      } else if (priceChange) await this.approvalsService.cancel(tx, 'price-change', p.id);
      await this.index(tx, next);
      await this.audit.record({
        action: 'update',
        entity: 'product',
        entityId: p.id,
        entityRef: p.sku,
        summary: needsApproval ? `Asked to change ${p.name} price to ${price} RWF` : `Updated ${p.name}`,
        ...(priceChange && { diff: { price: [p.price, price] } }),
      });
      return { product: this.redact(next, seesCost(user)), pendingApproval: needsApproval };
    });
  }

  /** Reverses the last edit within the undo window. */
  undo(user: SessionUser, sku: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const p = await this.bySku(tx, sku, true);
      const undo = p.undo as { at: string; prev: Record<string, unknown> } | null;
      if (!undo || this.clock.now().getTime() - Date.parse(undo.at) > UNDO_MINUTES * 60_000) throw new AppError('conflict', "This can't be undone any more.");
      const prev = Object.fromEntries(
        Object.entries(undo.prev).map(([k, v]) => [k, v !== null && (MONEY_FIELDS.includes(k) || k === 'pendingPrice') ? BigInt(v as string) : v]),
      ) as Partial<Product>;
      // Restoring a price must not let staff bypass approval of a later decision.
      if (prev.price !== undefined && user.role === 'department-staff') throw new AppError('forbidden', 'Ask the store manager to undo a price change.');
      const [next] = await tx.update(products).set({ ...prev, undo: null, version: p.version + 1 }).where(eq(products.id, p.id)).returning();
      if ('pendingPrice' in prev && !prev.pendingPrice) await this.approvalsService.cancel(tx, 'price-change', p.id);
      await this.index(tx, next);
      await this.audit.record({ action: 'update', entity: 'product', entityId: p.id, entityRef: p.sku, summary: `Undid change on ${p.name}` });
      return this.redact(next, seesCost(user));
    });
  }

  setArchived(user: SessionUser, sku: string, archived: boolean) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const p = await this.bySku(tx, sku, true);
      const [item] = await this.withStock(tx, [p], false);
      if (archived && item.reserved > 0) throw new AppError('conflict', `${item.reserved} reserved for open orders. Deliver or cancel them first.`);
      const [next] = await tx.update(products).set({ status: archived ? 'archived' : 'active', version: p.version + 1 }).where(eq(products.id, p.id)).returning();
      await this.audit.record({ action: 'update', entity: 'product', entityId: p.id, entityRef: p.sku, summary: `${archived ? 'Archived' : 'Restored'} ${p.name}` });
      return this.redact(next, seesCost(user));
    });
  }

  duplicate(user: SessionUser, sku: string) {
    allow(user, 'create');
    return this.tx.withTx(async (tx) => {
      const p = await this.bySku(tx, sku);
      const taken = new Set((await tx.select({ sku: products.sku }).from(products).where(ilike(products.sku, `${p.sku}-COPY%`))).map((r) => r.sku));
      let next = `${p.sku}-COPY`;
      for (let n = 2; taken.has(next); n++) next = `${p.sku}-COPY${n}`;
      const { id, createdAt: _a, updatedAt: _b, version: _v, pendingPrice: _pp, barcode: _bc, undo: _u, ...fields } = p;
      const [copy] = await tx
        .insert(products)
        .values({ ...fields, ...tenant(), sku: next, slug: `${slugify(p.name)}-${next.toLowerCase()}`, name: `${p.name} (copy)` })
        .returning();
      const source = await tx.select().from(variants).where(eq(variants.productId, id));
      await tx
        .insert(variants)
        .values(source.map((v, i) => ({ ...tenant(), productId: copy.id, sku: source.length > 1 ? `${next}-${i + 1}` : next, options: v.options, price: v.price })));
      await this.index(tx, copy);
      await this.audit.record({ action: 'create', entity: 'product', entityId: copy.id, entityRef: next, summary: `Copied ${p.name}` });
      return this.redact(copy, seesCost(user));
    });
  }
}
