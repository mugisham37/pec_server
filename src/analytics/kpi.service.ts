import { Injectable } from '@nestjs/common';
import { and, asc, eq, sql, type SQL } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { kpiSnapshots } from '../database/schema/analytics.js';
import { TxService } from '../database/tx.service.js';
import { addDays } from '../domain/dates.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { FeatureService } from '../shared/features.js';
import { CompanyContext } from '../shared/tenancy.js';
import { COVER_WINDOW_DAYS, METRICS, percent, stockCoverDays, type kpiQuery } from './kpi.rules.js';

type Business = keyof typeof METRICS;

/** RLS scopes every query below to the company in context. */
@Injectable()
export class KpiService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly features: FeatureService,
  ) {}

  async list(user: SessionUser, q: z.output<typeof kpiQuery>) {
    assertCan(user, q.business, 'view');
    await this.features.assert(CompanyContext.require().companyId, q.business);
    return this.tx.withTx(async (tx) => ({
      items: await tx
        .select({ metric: kpiSnapshots.metric, date: kpiSnapshots.date, value: kpiSnapshots.value, dims: kpiSnapshots.dims })
        .from(kpiSnapshots)
        .where(and(eq(kpiSnapshots.business, q.business), q.metric ? eq(kpiSnapshots.metric, q.metric) : undefined, sql`${kpiSnapshots.date} between ${q.from} and ${q.to}`))
        .orderBy(asc(kpiSnapshots.date), asc(kpiSnapshots.metric))
        // shortcut: capped, not paged; a year of every metric of one business fits.
        .limit(5000),
    }));
  }

  /**
   * Nightly: figures for yesterday. Safe to re-run, a day is overwritten.
   * shortcut: state figures (units, stock) are read now, so only the night's own run is exact.
   */
  async snapshot(date = addDays(this.clock.today(), -1)) {
    const { companyId } = CompanyContext.require();
    await this.tx.withTx(async (tx) => {
      const values = await this.compute(tx, date);
      const rows = (Object.keys(METRICS) as Business[]).flatMap((business) =>
        METRICS[business].flatMap((metric) => (values[metric] === null || values[metric] === undefined ? [] : [{ companyId, business, metric, date, value: values[metric] }])),
      );
      await tx
        .insert(kpiSnapshots)
        .values(rows)
        .onConflictDoUpdate({ target: [kpiSnapshots.companyId, kpiSnapshots.business, kpiSnapshots.metric, kpiSnapshots.date, kpiSnapshots.dims], set: { value: sql`excluded.value` } });
    });
  }

  private async one(tx: Tx, query: SQL) {
    const { rows } = (await tx.execute(query)) as unknown as { rows: Record<string, string | null>[] };
    return Object.fromEntries(Object.entries(rows[0] ?? {}).map(([k, v]) => [k, Number(v ?? 0)])) as Record<string, number>;
  }

  private async compute(tx: Tx, date: string): Promise<Record<string, number | null>> {
    const period = date.slice(0, 7);
    const onDay = (column: string) => sql`(${sql.raw(column)} at time zone 'Africa/Kigali')::date = ${date}::date`;
    const active = sql`l.status = 'active' and ${date}::date between l.start and l."end"`;

    const units = await this.one(
      tx,
      sql`select count(*) as total, count(*) filter (where exists (select 1 from real_estate.leases l where l.unit_id = u.id and ${active})) as occupied
          from real_estate.units u where u.deleted_at is null`,
    );
    const rent = await this.one(
      tx,
      sql`select sum(case l.frequency when 'monthly' then l.rent when 'quarterly' then l.rent / 3 else l.rent / 12 end) as roll from real_estate.leases l where ${active}`,
    );
    const paid = sql`coalesce((select sum(p.amount) from real_estate.rent_payments p where p.rent_invoice_id = i.id and p.reversed_at is null and (p.paid_at at time zone 'Africa/Kigali')::date <= ${date}::date), 0)`;
    const bills = await this.one(
      tx,
      sql`select sum(i.amount) filter (where i.period = ${period}) as invoiced,
                 sum(least(${paid}, i.amount)) filter (where i.period = ${period}) as collected,
                 sum(greatest(i.amount - ${paid}, 0)) filter (where i.due_date < ${date}::date) as arrears
          from real_estate.rent_invoices i where i.cancelled_at is null and i.kind <> 'deposit'`,
    );
    const tickets = await this.one(tx, sql`select sum(qty) as sold, sum(total) as revenue from events.ticket_sales where status = 'paid' and ${onDay('sold_at')}`);
    const orders = await this.one(
      tx,
      sql`select count(*) as n, avg((select sum(l.unit_price * l.qty - l.discount) from ecommerce.order_lines l where l.order_id = o.id) - o.discount) as aov
          from ecommerce.orders o where o.status not in ('draft', 'cancelled') and ${onDay('o.placed_at')}`,
    );
    // Cost of goods at each variant's current average cost, falling back to the product's.
    const margin = await this.one(
      tx,
      sql`select sum(l.unit_price * l.qty - l.discount) as revenue,
                 sum(l.qty * coalesce((select sum(s.avg_cost * s.on_hand) / nullif(sum(s.on_hand), 0) from stock.stock_levels s where s.variant_id = v.id and s.on_hand > 0), p.cost)) as cost
          from ecommerce.orders o
          join ecommerce.order_lines l on l.order_id = o.id
          join ecommerce.variants v on v.id = l.variant_id
          join ecommerce.products p on p.id = v.product_id
          where o.status = 'delivered' and ${onDay('o.delivered_at')}`,
    );
    const stock = await this.one(tx, sql`select sum(on_hand) as units, sum(on_hand * avg_cost) as value from stock.stock_levels`);
    const recent = await this.one(
      tx,
      sql`select sum(-qty) as sold from ecommerce.stock_movements
          where reason = 'sale' and (at at time zone 'Africa/Kigali')::date > ${addDays(date, -COVER_WINDOW_DAYS)}::date and (at at time zone 'Africa/Kigali')::date <= ${date}::date`,
    );

    return {
      occupancy: percent(units.occupied!, units.total!),
      collection_rate: percent(bills.collected!, bills.invoiced!),
      rent_roll: Math.round(rent.roll!),
      arrears: bills.arrears!,
      tickets_sold: tickets.sold!,
      event_revenue: tickets.revenue!,
      orders: orders.n!,
      average_order_value: Math.round(orders.aov!),
      gross_margin: Math.round(margin.revenue! - margin.cost!),
      stock_value: stock.value!,
      stock_cover_days: stockCoverDays(stock.units!, recent.sold!),
    };
  }
}
