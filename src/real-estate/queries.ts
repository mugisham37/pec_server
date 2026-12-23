/** SQL aggregates behind the real-estate lists and dashboards. Row-level security scopes them to the company. */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { periodEnd, periodOf } from '../domain/dates.js';
import type { Collection, SaleCommission } from './views.js';

export const paidDay = (col: string) => sql.raw(`(${col} at time zone 'Africa/Kigali')::date`);
export const list = (values: readonly string[]) => sql.join(values.map((v) => sql`${v}`), sql`, `);

/**
 * `with standing as (...)`: one row per lease with what it owes and where it stands, the SQL twin of
 * `leaseArrears` + `tenancyStatus` + `depositHeld` in views.ts. Keep them in step.
 */
export function standing(asOf: string): SQL {
  return sql`with recursive paid as (
    select rent_invoice_id as id, sum(amount) as paid from real_estate.rent_payments
    where reversed_at is null and ${paidDay('paid_at')} <= ${asOf}::date group by 1
  ), open_items as (
    select i.lease_id, greatest(i.amount - coalesce(p.paid, 0), 0) as balance, coalesce(p.paid, 0) as paid, i.due_date
    from real_estate.rent_invoices i join real_estate.leases l on l.id = i.lease_id left join paid p on p.id = i.id
    where i.cancelled_at is null and (i.due_date <= ${periodEnd(periodOf(asOf))}::date or (l."start" > ${asOf}::date and (i.kind = 'deposit' or i.period = to_char(l."start", 'YYYY-MM'))))
  ), arrears as (
    select lease_id, sum(balance) as owed,
      coalesce(sum(balance) filter (where due_date < ${asOf}::date), 0) as overdue,
      coalesce(max(${asOf}::date - due_date) filter (where due_date < ${asOf}::date), 0) as days_late,
      coalesce(bool_or(paid > 0) filter (where due_date < ${asOf}::date), false) as partial
    from open_items where balance > 0 group by lease_id
  ), deposits as (
    select i.lease_id, coalesce(sum(p.paid), 0) as held from real_estate.rent_invoices i left join paid p on p.id = i.id
    where i.kind = 'deposit' and i.cancelled_at is null group by i.lease_id
  ), chain(lease_id, at_id) as (
    select id, id from real_estate.leases
    union all
    select c.lease_id, l.renewal_of_id from chain c join real_estate.leases l on l.id = c.at_id
    where l.renewal_of_id is not null and not exists (select 1 from deposits d where d.lease_id = c.at_id)
  ), deposit as (
    select c.lease_id, coalesce(d.held, l.deposit) as held from chain c
    join real_estate.leases l on l.id = c.at_id left join deposits d on d.lease_id = c.at_id
    where d.lease_id is not null or l.renewal_of_id is null
  ), standing as (
    select l.id, l.ref, l.tenant_id, l.rent, l."start" as start_date, l."end" as end_date, l.status as lease_status, l.notice,
      u.label as unit_label, pr.id as property_id, pr.name as property_name, pr.slug as property_slug, pr.status as property_status,
      t.name as tenant_name, t.phone_bidx,
      coalesce(a.owed, 0) as owed, coalesce(a.overdue, 0) as overdue, coalesce(a.days_late, 0) as days_late, coalesce(a.partial, false) as partial,
      coalesce(dp.held, 0) as deposit,
      case
        when coalesce(a.overdue, 0) > 0 and l.status = 'active' and l."end" >= ${asOf}::date then case when a.partial then 'partial' else 'overdue' end
        when not (l.status = 'active' and l."end" >= ${asOf}::date) then 'ended'
        when l."start" > ${asOf}::date then 'upcoming'
        when l.notice is not null then 'notice'
        when exists (select 1 from real_estate.leases r where r.renewal_of_id = l.id and r.status = 'active') then 'renewed'
        when l."end" - ${asOf}::date <= 60 then 'ending'
        else 'active'
      end as status
    from real_estate.leases l
    join real_estate.units u on u.id = l.unit_id and u.deleted_at is null
    join real_estate.properties pr on pr.id = u.property_id
    join real_estate.tenants t on t.id = l.tenant_id
    left join arrears a on a.lease_id = l.id
    left join deposit dp on dp.lease_id = l.id
  )`;
}

export async function rows<T extends Record<string, unknown>>(tx: Tx, query: SQL): Promise<T[]> {
  return ((await tx.execute(query)) as unknown as { rows: T[] }).rows;
}

/** Non-deposit rent collected per property and month. `asOf` cuts off later-dated receipts. */
export async function collections(tx: Tx, periods: readonly string[], asOf?: string): Promise<Collection[]> {
  if (!periods.length) return [];
  const month = sql.raw(`to_char(p.paid_at at time zone 'Africa/Kigali', 'YYYY-MM')`);
  const found = await rows<{ property_id: string; period: string; amount: string; payments: string }>(
    tx,
    sql`select u.property_id, ${month} as period, sum(p.amount) as amount, count(distinct p.ref) as payments
      from real_estate.rent_payments p
      join real_estate.rent_invoices i on i.id = p.rent_invoice_id
      join real_estate.leases l on l.id = p.lease_id
      join real_estate.units u on u.id = l.unit_id and u.deleted_at is null
      where p.reversed_at is null and not (i.kind in ('deposit', 'service-charge', 'utility') and i.cancelled_at is null) and ${month} in (${list(periods)})
        ${asOf ? sql`and ${paidDay('p.paid_at')} <= ${asOf}::date` : sql``}
      group by 1, 2`,
  );
  return found.map((r) => ({ propertyId: r.property_id, period: r.period, amount: BigInt(r.amount), payments: Number(r.payments) }));
}

export async function saleCommissions(tx: Tx, periods: readonly string[]): Promise<SaleCommission[]> {
  const found = await rows<Record<string, string | null>>(
    tx,
    sql`select c.id, c.ref, c.period, c.landlord_id, c.basis, c.rate_bps, c.amount, c.status, c.received_at::text as received_at,
        d.title, d.seller, d.ref as deal_ref, a.amount as adj_amount, a.reason as adj_reason, a.requested_by_id as adj_by, a.created_at as adj_at
      from real_estate.commissions c
      left join real_estate.deals d on d.id = c.source_id
      left join real_estate.commission_adjustments a on a.commission_id = c.id and a.status = 'pending'
      where c.source = 'sale' and c.period in (${list(periods)})`,
  );
  return found.map((c) => ({
    id: c.id!,
    ref: c.ref!,
    period: c.period!,
    party: c.title ? `${c.title} · ${c.seller}` : 'Sale',
    landlordId: c.landlord_id,
    basis: BigInt(c.basis!),
    rateBps: Number(c.rate_bps),
    amount: BigInt(c.amount!),
    status: c.status!,
    receivedAt: c.received_at,
    sourceRef: c.deal_ref,
    pendingAdjustment: c.adj_amount ? { amount: BigInt(c.adj_amount), reason: c.adj_reason!, byId: c.adj_by!, at: new Date(c.adj_at!) } : null,
  }));
}

export type UnitCount = { type: string; occupied: number; total: number };

/** Units of active properties by property type, occupied on `asOf`. */
export async function occupancyByType(tx: Tx, asOf: string): Promise<UnitCount[]> {
  const found = await rows<{ type: string; occupied: string; total: string; maintenance: string; reserved: string }>(
    tx,
    sql`select type,
        count(*) as total,
        count(*) filter (where status = 'occupied') as occupied,
        count(*) filter (where status = 'maintenance') as maintenance,
        count(*) filter (where status = 'reserved') as reserved
      from (
        select pr.type, case
          when exists (select 1 from real_estate.leases l where l.unit_id = u.id and l.status = 'active' and l."start" <= ${asOf}::date and l."end" >= ${asOf}::date) then 'occupied'
          when exists (select 1 from real_estate.leases l where l.unit_id = u.id and l.status = 'active' and l."start" > ${asOf}::date) then 'reserved'
          else coalesce(u.hold::text, 'vacant') end as status
        from real_estate.units u join real_estate.properties pr on pr.id = u.property_id
        where u.deleted_at is null and pr.status = 'active'
      ) x group by type order by count(*) desc`,
  );
  return found.map((r) => ({ type: r.type, occupied: Number(r.occupied), total: Number(r.total), maintenance: Number(r.maintenance), reserved: Number(r.reserved) }));
}
