/** What an approver is looking at, for every subject but requisitions: who gets the money and for what. */
import { sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import {
  bills, commissionAdjustments, commissions, contracts, events, landlords, orderLines, orders, payouts, products,
  purchaseOrderLines, purchaseOrders, returnLines, returns, stockAdjustments, suppliers, taxReturns, ticketSales, variants,
} from '../database/schema/index.js';

export type ApprovalDetail = { counterparty?: string; lines: { description: string; qty?: number; unitPrice?: string; total: string }[] };
type Row = { id: string; party: string | null; description: string; qty: number | null; unit: string | null; total: string };

/** Keyed by subject id. The caller has already decided which approvals the user may see. */
export async function approvalDetails(tx: Tx, subjects: { type: string; id: string }[]) {
  const out = new Map<string, ApprovalDetail>();
  const of = (type: string) => subjects.filter((s) => s.type === type).map((s) => sql`${s.id}`);
  const parts: SQL[] = [];
  const add = (type: string, build: (ids: SQL) => SQL[]) => {
    const ids = of(type);
    if (ids.length) parts.push(...build(sql.join(ids, sql`, `)));
  };
  const line = (id: SQL, party: SQL, description: SQL, qty: SQL, unit: SQL, total: SQL, from: SQL, order = 0) =>
    sql`select ${id} as id, ${party} as party, ${description} as description, ${qty}::int as qty, ${unit}::text as unit, (${total})::text as total, ${sql.raw(String(order))} as ord from ${from}`;
  const none = sql`null`;

  add('bill', (ids) => {
    const one = (description: SQL, total: SQL, order: number, only = sql``) =>
      line(sql`b.id`, sql`b.supplier_name`, description, none, none, total, sql`${bills} b where b.id in (${ids})${only}`, order);
    return [one(sql`b.description || ' (net)'`, sql`b.net`, 0), one(sql`'VAT'`, sql`b.vat`, 1, sql` and b.vat > 0`), one(sql`'Withholding'`, sql`-b.withholding`, 2, sql` and b.withholding > 0`)];
  });
  add('purchase-order', (ids) => [
    line(sql`o.id`, sql`s.name`, sql`p.name`, sql`l.qty`, sql`l.unit_cost`, sql`l.qty * l.unit_cost`,
      sql`${purchaseOrders} o join ${suppliers} s on s.id = o.supplier_id join ${purchaseOrderLines} l on l.purchase_order_id = o.id join ${variants} v on v.id = l.variant_id join ${products} p on p.id = v.product_id where o.id in (${ids})`),
  ]);
  add('payout', (ids) => {
    const one = (description: SQL, total: SQL, order: number) =>
      line(sql`x.id`, sql`l.name`, description, none, none, total, sql`${payouts} x join ${landlords} l on l.id = x.landlord_id where x.id in (${ids})`, order);
    return [one(sql`'Rent collected ' || x.period`, sql`x.gross`, 0), one(sql`'Commission'`, sql`-x.commission`, 1), one(sql`'Deductions'`, sql`-x.deductions`, 2)];
  });
  add('commission-adjustment', (ids) => {
    const from = sql`${commissions} c join ${commissionAdjustments} a on a.commission_id = c.id and a.status = 'pending' left join ${landlords} l on l.id = c.landlord_id where c.id in (${ids})`;
    return [line(sql`c.id`, sql`l.name`, sql`'Current commission'`, none, none, sql`c.amount`, from, 0), line(sql`c.id`, sql`l.name`, sql`'Adjusted: ' || a.reason`, none, none, sql`a.amount`, from, 1)];
  });
  add('tax-return', (ids) => [line(sql`t.id`, sql`'RRA and RSSB'`, sql`'PAYE and RSSB ' || t.period`, none, none, sql`coalesce(t.filed_amount, (select a.amount from operations.approvals a where a.subject_id = t.id order by a.id desc limit 1), 0)`, sql`${taxReturns} t where t.id in (${ids})`)]);
  add('contract', (ids) => [line(sql`c.id`, sql`c.parties -> -1 ->> 'name'`, sql`c.title`, none, none, sql`c.value`, sql`${contracts} c where c.id in (${ids})`)]);
  add('refund', (ids) => [
    // A refund is either ticket sale or shop return.
    line(sql`s.id`, none, sql`e.name || ' tickets'`, sql`s.qty`, none, sql`s.total`, sql`${ticketSales} s join ${events} e on e.id = s.event_id where s.id in (${ids})`),
    line(sql`r.id`, none, sql`p.name || ' (' || o.ref || ')'`, sql`l.qty`, none, sql`coalesce(l.refund, ol.unit_price * l.qty)`,
      sql`${returns} r join ${orders} o on o.id = r.order_id join ${returnLines} l on l.return_id = r.id join ${orderLines} ol on ol.id = l.order_line_id join ${variants} v on v.id = ol.variant_id join ${products} p on p.id = v.product_id where r.id in (${ids})`),
  ]);
  add('price-change', (ids) => {
    const one = (description: SQL, total: SQL, order: number) => line(sql`p.id`, none, description, none, none, total, sql`${products} p where p.id in (${ids})`, order);
    return [one(sql`p.name || ': current price'`, sql`p.price`, 0), one(sql`p.name || ': new price'`, sql`coalesce(p.pending_price, p.price)`, 1)];
  });
  add('stock-write-off', (ids) => [
    line(sql`a.id`, none, sql`p.name`, sql`-a.delta`, none, sql`a.cost`, sql`${stockAdjustments} a join ${variants} v on v.id = a.variant_id join ${products} p on p.id = v.product_id where a.id in (${ids})`),
  ]);
  if (!parts.length) return out;

  const { rows } = (await tx.execute(sql`${sql.join(parts, sql` union all `)} order by ord`)) as unknown as { rows: Row[] };
  for (const r of rows) {
    const d = out.get(r.id) ?? { lines: [] };
    d.counterparty ??= r.party ?? undefined;
    d.lines.push({ description: r.description, qty: r.qty ?? undefined, unitPrice: r.unit ?? undefined, total: r.total });
    out.set(r.id, d);
  }
  return out;
}
