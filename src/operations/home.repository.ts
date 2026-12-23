import { Injectable } from '@nestjs/common';
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';

/**
 * Read-only dashboard queries. Every one of these is a cross-context read (finance, events, real estate,
 * e-commerce, compliance, identity, records); row-level security keeps them to the company.
 * shortcut: no caching; put Redis (30-60 s) in front when dashboards show up in slow-query logs.
 */
@Injectable()
export class HomeRepository {
  async rows<T = Record<string, unknown>>(tx: Tx, query: SQL): Promise<T[]> {
    return ((await tx.execute(query)) as unknown as { rows: T[] }).rows;
  }

  /** First column "v" of a single-row aggregate. */
  async value(tx: Tx, query: SQL): Promise<bigint> {
    const [row] = await this.rows<{ v: string | number | null }>(tx, query);
    return BigInt(row?.v ?? 0);
  }

  /** Kigali calendar date of a timestamptz column. */
  day(column: string) {
    return sql.raw(`(${column} at time zone 'Africa/Kigali')::date`);
  }

  /** Income and expense from the ledger between two dates, optionally one department. */
  async profitAndLoss(tx: Tx, from: string, to: string, department?: string) {
    const [row] = await this.rows<{ income: string; expenses: string }>(
      tx,
      sql`select coalesce(sum(l.credit - l.debit) filter (where a.type = 'income'), 0) as income,
                 coalesce(sum(l.debit - l.credit) filter (where a.type = 'expense'), 0) as expenses
          from finance.journal_lines l
          join finance.journal_entries e on e.id = l.entry_id
          join finance.ledger_accounts a on a.id = l.ledger_account_id
          where e.date between ${from} and ${to} ${department ? sql`and l.department_id = ${department}` : sql``}`,
    );
    const income = BigInt(row.income);
    const expenses = BigInt(row.expenses);
    return { income, expenses, net: income - expenses, margin: income ? Number(income - expenses) / Number(income) : 0 };
  }

  monthly(tx: Tx, from: string, to: string) {
    return this.rows<{ period: string; income: string; expenses: string }>(
      tx,
      sql`select to_char(e.date, 'YYYY-MM') as period,
                 coalesce(sum(l.credit - l.debit) filter (where a.type = 'income'), 0) as income,
                 coalesce(sum(l.debit - l.credit) filter (where a.type = 'expense'), 0) as expenses
          from finance.journal_lines l
          join finance.journal_entries e on e.id = l.entry_id
          join finance.ledger_accounts a on a.id = l.ledger_account_id
          where e.date between ${from} and ${to}
          group by 1`,
    );
  }

  cash(tx: Tx) {
    return this.rows<{ id: string; name: string; kind: string; balance: string }>(
      tx,
      sql`select a.id, a.name, a.kind, coalesce(b.balance, a.opening_balance) as balance
          from finance.accounts a left join finance.account_balances b on b.account_id = a.id order by a.name`,
    );
  }

  /** Issued, unpaid invoices (VAT added per line). */
  async receivables(tx: Tx, today: string) {
    const [row] = await this.rows<{ total: string; overdue: string; count: string }>(
      tx,
      sql`select coalesce(sum(t.total), 0) as total,
                 coalesce(sum(t.total) filter (where t.due_date < ${today}), 0) as overdue,
                 count(*) filter (where t.due_date < ${today}) as count
          from (
            select i.id, i.due_date,
                   sum(round(l.quantity * l.unit_price) + case when l.vat = 'standard' then round(round(l.quantity * l.unit_price) * 0.18) else 0 end) as total
            from finance.invoices i join finance.invoice_lines l on l.invoice_id = i.id
            where i.status = 'issued' group by i.id, i.due_date
          ) t`,
    );
    return { total: BigInt(row.total), overdue: BigInt(row.overdue), count: Number(row.count) };
  }

  async arrears(tx: Tx, today: string) {
    const [row] = await this.rows<{ total: string; tenants: string }>(
      tx,
      sql`select coalesce(sum(t.outstanding), 0) as total, count(distinct t.lease_id) as tenants
          from (
            select i.lease_id, i.amount - coalesce((select sum(p.amount) from real_estate.rent_payments p where p.rent_invoice_id = i.id), 0) as outstanding
            from real_estate.rent_invoices i where i.due_date < ${today}
          ) t where t.outstanding > 0`,
    );
    return { total: BigInt(row.total), tenants: Number(row.tenants) };
  }

  async occupancy(tx: Tx) {
    const [row] = await this.rows<{ total: string; occupied: string }>(
      tx,
      sql`select count(*) as total,
                 count(*) filter (where exists (select 1 from real_estate.leases l where l.unit_id = u.id and l.status = 'active')) as occupied
          from real_estate.units u join real_estate.properties p on p.id = u.property_id where p.status = 'active'`,
    );
    const total = Number(row.total);
    const occupied = Number(row.occupied);
    return { total, occupied, vacant: total - occupied, rate: total ? occupied / total : 0 };
  }

  async stock(tx: Tx) {
    const [row] = await this.rows<{ low: string; out: string }>(
      tx,
      sql`select count(*) filter (where s.qty <= s.low_stock_at) as low, count(*) filter (where s.qty <= 0) as out
          from (
            select p.id, p.low_stock_at, coalesce(sum(m.qty), 0) as qty
            from ecommerce.products p
            left join ecommerce.variants v on v.product_id = p.id
            left join ecommerce.stock_movements m on m.variant_id = v.id
            where p.status = 'active' group by p.id, p.low_stock_at
          ) s`,
    );
    return { low: Number(row.low), out: Number(row.out) };
  }

  /** Paid shop orders (VAT-inclusive total incl. delivery, less discounts). */
  shopRevenue(tx: Tx, from: string, to: string) {
    return this.value(
      tx,
      sql`select coalesce(sum(o.delivery_fee - o.discount + coalesce((select sum(l.unit_price * l.qty - l.discount) from ecommerce.order_lines l where l.order_id = o.id), 0)), 0) as v
          from ecommerce.orders o where ${this.day('o.paid_at')} between ${from} and ${to}`,
    );
  }
}
