import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { orderLines, orders, products, returns, suppliers, variants } from '../database/schema/ecommerce.js';
import { transactions } from '../database/schema/finance.js';
import { addDays } from '../domain/dates.js';
import { netFromGross } from '../domain/rules.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { Money } from '../shared/money.js';
import { DEPT, seesCost } from './access.js';
import { LIVE, reorderQty } from './ecommerce.rules.js';
import { orderCogs, orderTotal, orderVat } from './queries.js';
import { OrdersRepository } from './orders.repository.js';
import { productAvailable, ProductsService } from './products.service.js';
import { ReturnsService } from './returns.service.js';
import { view } from './views.js';

const SPEND = [LEDGER.marketing, LEDGER.transport, LEDGER.bankCharges];
const day = sql<string>`to_char(${orders.placedAt} at time zone 'Africa/Kigali', 'YYYY-MM-DD')`;
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

@Injectable()
export class ReportsService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly repo: OrdersRepository,
    private readonly productsService: ProductsService,
    private readonly returnsService: ReturnsService,
  ) {}

  /** Orders placed in range (not draft or cancelled), summed per day in SQL. */
  private async placed(tx: Tx, from: string, to: string) {
    const per = tx
      .select({ date: day.as('date'), total: sql<string>`${orderTotal}`.as('total'), vat: sql<string>`${orderVat}`.as('vat'), cogs: sql<string>`${orderCogs}`.as('cogs') })
      .from(orders)
      .where(and(ne(orders.status, 'draft'), ne(orders.status, 'cancelled'), sql`${day} between ${from} and ${to}`))
      .as('per');
    const rows = await tx
      .select({ date: per.date, orders: sql<number>`count(*)`.mapWith(Number), total: sql<string>`sum(${per.total})`, vat: sql<string>`sum(${per.vat})`, cogs: sql<string>`sum(${per.cogs})` })
      .from(per)
      .groupBy(per.date);
    return rows.map((r) => ({ date: r.date, orders: r.orders, total: BigInt(r.total), vat: BigInt(r.vat), cogs: BigInt(r.cogs) }));
  }

  private async results(tx: Tx, rows: Awaited<ReturnType<ReportsService['placed']>>, from: string, to: string, cost: boolean) {
    const sales = rows.reduce((s, o) => s + o.total, 0n);
    const vat = rows.reduce((s, o) => s + o.vat, 0n);
    const { refunded } = await this.returnsService.summary(tx, from, to);
    const count = rows.reduce((s, o) => s + o.orders, 0);
    const out = { sales, vat, orders: count, average: count ? sales / BigInt(count) : 0n, refunds: refunded };
    if (!cost) return out;
    const cogs = rows.reduce((s, o) => s + o.cogs, 0n);
    const [{ spent }] = await tx
      .select({ spent: sql<string>`coalesce(sum(${transactions.amount}), 0)` })
      .from(transactions)
      .where(
        and(
          eq(transactions.departmentId, DEPT),
          eq(transactions.direction, 'out'),
          ne(transactions.status, 'void'),
          inArray(transactions.ledgerCode, SPEND),
          sql`${transactions.date} between ${from} and ${to}`,
        ),
      );
    const gross = sales - vat - cogs;
    const spend = BigInt(spent);
    const netRefunds = BigInt(netFromGross(Money.toNumber(refunded)).net);
    return { ...out, cogs, gross, margin: sales - vat ? Number(gross) / Number(sales - vat) : 0, spend, net: gross - netRefunds - spend };
  }

  /** Daily (up to 62 days) or monthly buckets. */
  private series(rows: { date: string; total: bigint; orders: number }[], from: string, to: string) {
    const days = daysBetween(from, to) + 1;
    const monthly = days > 62;
    const key = (d: string) => (monthly ? d.slice(0, 7) : d);
    const buckets = new Map<string, { sales: bigint; orders: number }>();
    for (let i = 0; i < days; i++) buckets.set(key(addDays(from, i)), { sales: 0n, orders: 0 });
    for (const o of rows) {
      const b = buckets.get(key(o.date));
      if (b) {
        b.sales += o.total;
        b.orders += o.orders;
      }
    }
    return { monthly, points: [...buckets.entries()].map(([date, v]) => ({ date, ...v })) };
  }

  /** Results for the period and the one before, series, live pipeline, best sellers, alerts, returns. */
  overview(user: SessionUser, from: string, to: string) {
    return this.tx.withTx(async (tx) => {
      const span = daysBetween(from, to) + 1;
      const prevTo = addDays(from, -1);
      const prevFrom = from.endsWith('-01') && span >= 28 && span <= 31 ? `${prevTo.slice(0, 7)}-01` : addDays(from, -span);
      const cost = seesCost(user);
      const current = await this.placed(tx, from, to);
      const previous = await this.placed(tx, prevFrom, prevTo);

      const open = await tx
        .select()
        .from(orders)
        .where(
          or(
            inArray(orders.status, LIVE),
            and(eq(orders.status, 'delivered'), sql`(${orders.deliveredAt} at time zone 'Africa/Kigali')::date = ${this.clock.today()}::date`),
          ),
        );
      const views = await this.repo.views(tx, open);
      const pipeline = LIVE.map((status) => {
        const list = views.filter((v) => v.order.status === status);
        const unpaid = list.filter((v) => v.order.paymentStatus === 'unpaid' && v.order.paymentMethod !== 'cod' && v.order.paymentMethod !== 'invoice');
        return { status, count: list.length, value: list.reduce((s, v) => s + v.total, 0n), unpaid: unpaid.length, delayed: list.filter((v) => v.delayed).length };
      });
      // The period's outcome: delivered in range, and cancelled (placed) or returned (delivered) in range.
      const deliveredDay = sql`(${orders.deliveredAt} at time zone 'Africa/Kigali')::date`;
      const lost = sql`${orders.status} <> 'delivered'`;
      const done = sql`${orders.status} <> 'cancelled'`;
      const count = (filter: SQL) => sql<number>`count(*) filter (where ${filter})`.mapWith(Number);
      const value = (filter: SQL) => sql<string>`coalesce(sum(${orderTotal}) filter (where ${filter}), 0)`;
      const [ended] = await tx
        .select({ delivered: count(done), deliveredValue: value(done), closed: count(lost), closedValue: value(lost) })
        .from(orders)
        .where(
          or(
            and(inArray(orders.status, ['delivered', 'returned']), sql`${deliveredDay} between ${from}::date and ${to}::date`),
            and(eq(orders.status, 'cancelled'), sql`${day} between ${from} and ${to}`),
          ),
        );
      const waiting = await tx.select().from(returns).where(inArray(returns.status, ['requested', 'approved', 'received', 'awaiting-approval'])).orderBy(desc(returns.requestedAt)).limit(10);

      const units = sql<number>`sum(${orderLines.qty})`.mapWith(Number);
      const revenue = sql<string>`sum(${orderLines.unitPrice} * ${orderLines.qty} - ${orderLines.discount})`;
      const top = await tx
        .select({ id: variants.productId, units, revenue })
        .from(orderLines)
        .innerJoin(orders, eq(orders.id, orderLines.orderId))
        .innerJoin(variants, eq(variants.id, orderLines.variantId))
        .where(and(sql`${orders.status} not in ('draft', 'cancelled')`, sql`(${orders.placedAt} at time zone 'Africa/Kigali')::date between ${from}::date and ${to}::date`))
        .groupBy(variants.productId)
        .orderBy(desc(revenue), variants.productId)
        .limit(5);
      const before = await this.productsService.sold(tx, top.map((t) => t.id), prevFrom, prevTo);
      const topRows = top.length ? await tx.select({ id: products.id, name: products.name, sku: products.sku, category: products.category, image: products.image }).from(products).where(inArray(products.id, top.map((t) => t.id))) : [];

      const lowRows = await tx
        .select()
        .from(products)
        .where(and(eq(products.status, 'active'), sql`${productAvailable} <= ${products.lowStockAt}`));
      const alerts = (await this.productsService.withStock(tx, lowRows, cost))
        .map((a) => ({ ...a, suggested: reorderQty({ ...a, lowStockAt: a.product.lowStockAt, maxStock: a.product.maxStock }) }))
        .sort((a, b) => a.available - b.available);

      return {
        seesCost: cost,
        results: await this.results(tx, current, from, to, cost),
        previous: await this.results(tx, previous, prevFrom, prevTo, cost),
        series: this.series(current, from, to),
        prevSeries: this.series(previous, prevFrom, prevTo),
        pipeline: {
          live: pipeline,
          delivered: { count: ended!.delivered, value: BigInt(ended!.deliveredValue) },
          closed: { count: ended!.closed, value: BigInt(ended!.closedValue) },
        },
        deliveries: views,
        best: top.map((t) => ({ product: topRows.find((p) => p.id === t.id), units: t.units, revenue: BigInt(t.revenue), prevUnits: before.get(t.id)?.units ?? 0 })),
        alerts,
        returns: { ...(await this.returnsService.summary(tx, from, to)), pending: waiting.map(view) },
        products: (await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(products).where(eq(products.status, 'active')))[0].n,
        suppliers: await tx.select({ id: suppliers.id, name: suppliers.name, leadTimeDays: suppliers.leadTimeDays }).from(suppliers),
      };
    });
  }
}
