import { linkParty } from '../parties/link.js';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { customers, orders, products, purchaseOrderLines, purchaseOrders, returns, suppliers } from '../database/schema/ecommerce.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { blindIndex, decrypt, encrypt } from '../shared/auth/secrets.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { CompanyContext } from '../shared/tenancy.js';
import { SearchService } from '../shared/search/search.service.js';
import { allow, DEPT, found, seesCost, tenant } from './access.js';
import { LIVE, normalizeRwPhone, slugify } from './ecommerce.rules.js';
import type { createCustomerBody, createSupplierBody, customersQuery, suppliersQuery } from './ecommerce.schemas.js';
import { FinanceGateway } from './finance.gateway.js';
import { OrdersRepository } from './orders.repository.js';
import { ProductsService } from './products.service.js';
import { view } from './views.js';
import { keyset, like } from '../real-estate/keyset.js';
import { orderTotal } from './queries.js';

type Customer = typeof customers.$inferSelect;
type Supplier = typeof suppliers.$inferSelect;

@Injectable()
export class PartiesService {
  constructor(
    private readonly tx: TxService,
    private readonly config: ConfigService<Env, true>,
    private readonly audit: AuditService,
    private readonly search: SearchService,
    private readonly ordersRepo: OrdersRepository,
    private readonly productsService: ProductsService,
    private readonly finance: FinanceGateway,
  ) {}

  /** The customer as the API shows it, phone decrypted. */
  customerView(c: Customer) {
    return { ...view(c), phone: c.phoneEnc ? decrypt(this.config.get('PII_KEY', { infer: true }), c.phoneEnc) : null };
  }

  private async stats(tx: Tx, customerIds: string[]) {
    const none = { orders: 0, spent: 0n, unpaid: 0n, open: 0, lastOrder: undefined as Date | undefined, returns: 0 };
    if (!customerIds.length) return new Map<string, typeof none>();
    const sum = (filter: string) => sql<string>`coalesce(sum(${orderTotal}) filter (where ${sql.raw(filter)}), 0)`;
    const rows = await tx
      .select({
        id: orders.customerId,
        orders: sql<number>`count(*)`.mapWith(Number),
        spent: sum("ecommerce.orders.payment_status <> 'unpaid'"),
        unpaid: sum("ecommerce.orders.payment_status = 'unpaid'"),
        open: sql<number>`count(*) filter (where ${sql.raw(`ecommerce.orders.status in (${LIVE.map((x) => `'${x}'`).join(',')})`)})`.mapWith(Number),
        lastOrder: sql`max(${orders.placedAt})`.mapWith(orders.placedAt),
        returns: sql<number>`coalesce(sum((select count(*) from ecommerce.returns r where r.order_id = ${sql.raw('ecommerce.orders.id')})), 0)`.mapWith(Number),
      })
      .from(orders)
      .where(and(inArray(orders.customerId, customerIds), sql`${orders.status} not in ('draft', 'cancelled')`))
      .groupBy(orders.customerId);
    return new Map(
      customerIds.map((cid) => {
        const r = rows.find((x) => x.id === cid);
        return [cid, r ? { orders: r.orders, spent: BigInt(r.spent), unpaid: BigInt(r.unpaid), open: r.open, lastOrder: r.lastOrder as Date | undefined, returns: r.returns } : none];
      }),
    );
  }

  statsFor(tx: Tx, customerId: string) {
    return this.stats(tx, [customerId]).then((m) => m.get(customerId)!);
  }

  listCustomers(q: z.output<typeof customersQuery>) {
    const mine = sql`o.customer_id = ${customers.id} and o.status not in ('draft', 'cancelled')`;
    const money = (extra: string) =>
      sql`coalesce((select sum((select coalesce(sum(l.unit_price * l.qty - l.discount), 0) from ecommerce.order_lines l where l.order_id = o.id) - o.discount + o.delivery_fee)
        from ecommerce.orders o where ${mine} and ${sql.raw(extra)}), 0)`;
    const count = sql`(select count(*) from ecommerce.orders o where ${mine})`;
    const phone = q.q && normalizeRwPhone(q.q);
    return this.tx.withTx(async (tx) => {
      const where = and(
        q.kind ? eq(customers.kind, q.kind) : undefined,
        q.q
          ? or(
              ilike(customers.name, like(q.q)),
              ilike(customers.address, like(q.q)),
              // Phones are encrypted: only a full number matches.
              phone ? eq(customers.phoneBidx, blindIndex(this.config.get('PII_KEY', { infer: true }), phone.replaceAll(' ', ''))) : undefined,
            )
          : undefined,
      );
      const keys = {
        name: customers.name,
        orders: count,
        spent: money("o.payment_status <> 'unpaid'"),
        unpaid: money("o.payment_status = 'unpaid'"),
        last: sql`coalesce((select max(o.placed_at) from ecommerce.orders o where ${mine}), '-infinity')`,
      };
      const k = keyset(q, keys, '-spent', customers.id);
      const rows = await tx.select({ row: customers, id: customers.id, key: k.key }).from(customers).where(and(where, k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const paged = k.page(rows, q.limit);
      const page = { nextCursor: paged.nextCursor, items: paged.items.map((r) => r.row) };
      const stats = await this.stats(tx, page.items.map((c) => c.id));
      const [{ total }] = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(customers).where(where);
      const [summary] = await tx
        .select({
          all: sql<number>`count(*)`.mapWith(Number),
          returning: sql<number>`count(*) filter (where ${count} > 1)`.mapWith(Number),
          spent: sql<string>`coalesce(sum(${keys.spent}), 0)`,
        })
        .from(customers);
      return { ...page, items: page.items.map((c) => ({ customer: this.customerView(c), stats: stats.get(c.id)! })), total, summary };
    });
  }

  getCustomer(slug: string) {
    return this.tx.withTx(async (tx) => {
      const c = found((await tx.select().from(customers).where(eq(customers.slug, slug)))[0], 'Customer');
      const mine = await tx.select().from(orders).where(and(eq(orders.customerId, c.id), ne(orders.status, 'draft'))).orderBy(desc(orders.placedAt)).limit(100);
      const views = await this.ordersRepo.views(tx, mine);
      return { customer: this.customerView(c), stats: await this.statsFor(tx, c.id), orders: views, returns: views.flatMap((v) => v.returns) };
    });
  }

  /** The customer behind a checkout phone number, created on the first order. */
  async findOrCreateBuyer(tx: Tx, buyer: { name: string; phone: string; email?: string }, area: string): Promise<string> {
    const phone = normalizeRwPhone(buyer.phone);
    if (!phone) throw new AppError('invalid', 'Enter a valid MTN or Airtel number (07X XXX XXXX).');
    const key = this.config.get('PII_KEY', { infer: true });
    const partyId = await linkParty(tx, key, { name: buyer.name, phone, email: buyer.email, role: 'customer' });
    const bidx = blindIndex(key, phone.replaceAll(' ', ''));
    const [known] = await tx.select({ id: customers.id }).from(customers).where(or(eq(customers.partyId, partyId), eq(customers.phoneBidx, bidx))).limit(1);
    if (known) return known.id;
    const { companyId, userId } = CompanyContext.require();
    const [c] = await tx
      .insert(customers)
      .values({ companyId, createdBy: userId, partyId, slug: `${slugify(buyer.name)}-${uuidv7().slice(-8)}`, name: buyer.name, kind: 'person', email: buyer.email, phoneEnc: encrypt(key, phone), phoneBidx: bidx, address: `${area || 'Kigali'}, Kigali` })
      .returning({ id: customers.id });
    return c.id;
  }

  createCustomer(user: SessionUser, input: z.output<typeof createCustomerBody>) {
    allow(user, 'create');
    const phone = input.phone ? normalizeRwPhone(input.phone) : null;
    if (input.phone && !phone) throw new AppError('invalid', 'Enter a valid MTN or Airtel number (07X XXX XXXX).');
    const tin = input.tin?.replace(/\s/g, '') || undefined;
    if (tin && !/^\d{9}$/.test(tin)) throw new AppError('invalid', 'A TIN has 9 digits.');
    const key = this.config.get('PII_KEY', { infer: true });
    return this.tx.withTx(async (tx) => {
      const base = slugify(input.name);
      const partyId = await linkParty(tx, key, { name: input.name, kind: tin ? 'company' : 'person', phone, email: input.email, tin, role: tin ? 'business-customer' : 'customer' });
      let c: Customer | undefined;
      for (let n = 1; !c; n++) {
        [c] = await tx
          .insert(customers)
          .values({
            ...tenant(),
            slug: n === 1 ? base : `${base}-${n}`,
            name: input.name,
            kind: tin ? 'company' : 'person',
            email: input.email,
            ...(phone && { phoneEnc: encrypt(key, phone), phoneBidx: blindIndex(key, phone.replaceAll(' ', '')) }),
            tin,
            address: `${input.area || 'Kigali'}, Kigali`,
            prefers: input.prefers,
            partyId,
          })
          .onConflictDoNothing({ target: [customers.companyId, customers.slug] })
          .returning();
      }
      await this.search.index(tx, { entityType: 'customer', entityId: c.id, title: c.name, href: `/ecommerce/customers/${c.slug}`, module: 'ecommerce', departmentId: DEPT });
      await this.audit.record({ action: 'create', entity: 'customer', entityId: c.id, entityRef: c.name, summary: `Added customer ${c.name}` });
      return this.customerView(c);
    });
  }

  private async supplierStats(tx: Tx, supplierIds: string[]) {
    type Row = Record<'id' | 'products' | 'pos' | 'open' | 'open_value' | 'spent' | 'owed', string> & { last_po: string | null };
    const found = supplierIds.length
      ? ((await tx.execute(sql`
          select s.id,
            (select count(*) from ecommerce.products p where p.supplier_id = s.id and p.status = 'active') as products,
            (select count(*) from ecommerce.purchase_orders po where po.supplier_id = s.id) as pos,
            (select count(*) from ecommerce.purchase_orders po where po.supplier_id = s.id and po.status in ('sent', 'partially-received', 'pending-approval')) as open,
            (select coalesce(sum((l.qty - l.received_qty) * l.unit_cost), 0) from ecommerce.purchase_order_lines l join ecommerce.purchase_orders po on po.id = l.purchase_order_id
              where po.supplier_id = s.id and po.status in ('sent', 'partially-received')) as open_value,
            (select coalesce(sum(b.net + b.vat), 0) from finance.bills b where b.supplier_id = s.id and b.status <> 'void') as spent,
            (select coalesce(sum(b.net + b.vat - b.withholding), 0) from finance.bills b where b.supplier_id = s.id and b.status not in ('void', 'paid')) as owed,
            (select max(po.ordered_at)::text from ecommerce.purchase_orders po where po.supplier_id = s.id) as last_po
          from ecommerce.suppliers s where s.id in (${sql.join(supplierIds.map((x) => sql`${x}`), sql`, `)})`)) as unknown as { rows: Row[] }).rows
      : [];
    return new Map(
      found.map((r) => [
        r.id,
        { products: Number(r.products), pos: Number(r.pos), open: Number(r.open), openValue: BigInt(r.open_value), spent: BigInt(r.spent), owed: BigInt(r.owed), lastPo: r.last_po ?? undefined },
      ]),
    );
  }

  listSuppliers(q: z.output<typeof suppliersQuery>) {
    return this.tx.withTx(async (tx) => {
      const k = keyset(q, { name: suppliers.name, leadTime: sql`coalesce(${suppliers.leadTimeDays}, 0)`, terms: suppliers.paymentTermsDays }, 'name', suppliers.id);
      const needle = q.q ? like(q.q) : undefined;
      const where = needle ? or(ilike(suppliers.name, needle), ilike(suppliers.tin, needle)) : undefined;
      const rows = await tx.select({ row: suppliers, id: suppliers.id, key: k.key }).from(suppliers).where(and(where, k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const [{ total }] = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(suppliers).where(where);
      const page = k.page(rows, q.limit);
      const stats = await this.supplierStats(tx, page.items.map((r) => r.id));
      return { items: page.items.map((r) => ({ supplier: view(r.row), stats: stats.get(r.id)! })), nextCursor: page.nextCursor, total };
    });
  }

  getSupplier(user: SessionUser, slug: string) {
    return this.tx.withTx(async (tx) => {
      const s: Supplier = found((await tx.select().from(suppliers).where(eq(suppliers.slug, slug)))[0], 'Supplier');
      const cost = seesCost(user);
      const stocked = await tx.select().from(products).where(eq(products.supplierId, s.id));
      const pos = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.supplierId, s.id)).orderBy(desc(purchaseOrders.id)).limit(50);
      return {
        supplier: view(s),
        stats: (await this.supplierStats(tx, [s.id])).get(s.id)!,
        products: await this.productsService.withStock(tx, stocked, cost),
        orders: await this.orderTotals(tx, pos, cost),
        bills: (await this.finance.billsOfSupplier(tx, s.id)).map(view),
        seesCost: cost,
      };
    });
  }

  private async orderTotals(tx: Tx, pos: (typeof purchaseOrders.$inferSelect)[], cost: boolean) {
    const lines = pos.length ? await tx.select().from(purchaseOrderLines).where(inArray(purchaseOrderLines.purchaseOrderId, pos.map((p) => p.id))) : [];
    return pos.map((p) => ({
      po: view(p),
      ...(cost && { total: lines.filter((l) => l.purchaseOrderId === p.id).reduce((s, l) => s + BigInt(l.qty) * l.unitCost, 0n) }),
    }));
  }

  createSupplier(user: SessionUser, input: z.output<typeof createSupplierBody>) {
    allow(user, 'create');
    const phone = input.phone ? normalizeRwPhone(input.phone) : null;
    if (input.phone && !phone) throw new AppError('invalid', 'Enter a valid MTN or Airtel number (07X XXX XXXX).');
    return this.tx.withTx(async (tx) => {
      const { phone: _p, email, ...fields } = input;
      const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: input.name, kind: 'company', phone, email, tin: input.tin, role: 'supplier' });
      // A duplicate name or TIN is a unique violation → 409.
      const [s] = await tx
        .insert(suppliers)
        .values({ ...fields, partyId, ...tenant(), slug: slugify(input.name), contact: { ...(phone && { phone }), ...(email && { email }) } })
        .returning();
      await this.search.index(tx, { entityType: 'supplier', entityId: s.id, title: s.name, href: `/ecommerce/suppliers/${s.slug}`, module: 'ecommerce', departmentId: DEPT });
      await this.audit.record({ action: 'create', entity: 'supplier', entityId: s.id, entityRef: s.name, summary: `Added supplier ${s.name}` });
      return view(s);
    });
  }
}
