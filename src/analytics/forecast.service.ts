import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import { TxService } from '../database/tx.service.js';
import { addDays } from '../domain/dates.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { FeatureService, type Feature } from '../shared/features.js';
import { CompanyContext } from '../shared/tenancy.js';
import { breakEven, rentRoll, reorderDate } from './forecast.rules.js';
import { COVER_WINDOW_DAYS } from './kpi.rules.js';

/** RLS scopes every query below to the company in context. */
@Injectable()
export class ForecastService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly features: FeatureService,
  ) {}

  private async may(user: SessionUser, business: Feature) {
    assertCan(user, business, 'view');
    await this.features.assert(CompanyContext.require().companyId, business);
  }

  private rows<T>(query: SQL) {
    return this.tx.withTx(async (tx) => ((await tx.execute(query)) as unknown as { rows: T[] }).rows);
  }

  async rentRoll(user: SessionUser) {
    await this.may(user, 'real-estate');
    const today = this.clock.today();
    const leases = await this.rows<{ monthly: string; start: string; end: string }>(
      sql`select case frequency when 'monthly' then rent when 'quarterly' then rent / 3 else rent / 12 end as monthly, start::text, "end"::text
          from real_estate.leases where status <> 'ended' and "end" >= ${`${today.slice(0, 7)}-01`}::date`,
    );
    return { items: rentRoll(leases.map((l) => ({ ...l, monthly: Number(l.monthly) })), today) };
  }

  /** Upcoming events: budgeted cost against paid ticket sales. */
  async breakEven(user: SessionUser) {
    await this.may(user, 'events');
    const rows = await this.rows<{ slug: string; name: string; starts_at: Date; cost: string; revenue: string; sold: string; cheapest: string }>(
      sql`select e.slug, e.name, e.starts_at,
            coalesce((select sum(b.budgeted) from events.event_budget_lines b where b.event_id = e.id), 0) as cost,
            coalesce((select sum(s.total) from events.ticket_sales s where s.event_id = e.id and s.status = 'paid'), 0) as revenue,
            coalesce((select sum(s.qty) from events.ticket_sales s where s.event_id = e.id and s.status = 'paid'), 0) as sold,
            coalesce((select min(t.price) from events.ticket_types t where t.event_id = e.id and t.price > 0), 0) as cheapest
          from events.events e
          where e.deleted_at is null and e.ends_at >= ${this.clock.now().toISOString()}::timestamptz and e.status <> 'cancelled'
          order by e.starts_at limit 50`,
    );
    return {
      items: rows.map((r) => ({ slug: r.slug, name: r.name, startsAt: r.starts_at, cost: Number(r.cost), revenue: Number(r.revenue), sold: Number(r.sold), ...breakEven(Number(r.cost), Number(r.revenue), Number(r.sold), Number(r.cheapest)) })),
    };
  }

  /** Stock with a reorder point, soonest first. */
  async reorder(user: SessionUser) {
    await this.may(user, 'ecommerce');
    const today = this.clock.today();
    const rows = await this.rows<{ sku: string; name: string; location: string; available: number; reorder_point: number; sold: string }>(
      sql`select v.sku, p.name, loc.name as location, l.on_hand - l.reserved as available, l.reorder_point,
            coalesce((select sum(-m.qty) from ecommerce.stock_movements m where m.variant_id = l.variant_id and m.reason = 'sale'
              and m.at >= ${addDays(today, -COVER_WINDOW_DAYS)}::date), 0) as sold
          from stock.stock_levels l
          join ecommerce.variants v on v.id = l.variant_id
          join ecommerce.products p on p.id = v.product_id
          join locations.locations loc on loc.id = l.location_id
          where l.reorder_point is not null limit 2000`,
    );
    return {
      items: rows
        .map((r) => ({ sku: r.sku, name: r.name, location: r.location, available: r.available, reorderPoint: r.reorder_point, soldLast30: Number(r.sold), reorderOn: reorderDate(r.available, r.reorder_point, Number(r.sold), COVER_WINDOW_DAYS, today) }))
        .sort((a, b) => (a.reorderOn ?? '9999').localeCompare(b.reorderOn ?? '9999')),
    };
  }
}
