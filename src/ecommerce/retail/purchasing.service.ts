import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { STOCK_WRITE_OFF_THRESHOLD } from '../../domain/rules.js';
import { encrypt } from '../../shared/auth/secrets.js';
import { paged } from './page.js';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { products, purchaseOrderLines, purchaseOrders, stockMovements, suppliers, variants } from '../../database/schema/ecommerce.js';
import { locations } from '../../database/schema/locations.js';
import { landedCosts, poConfirmations, rfqQuotes, rfqs, shopSettings, supplierInvoices, supplierReturns } from '../../database/schema/shop.js';
import { batches, stockCounts, stockLevels, stockTransfers } from '../../database/schema/stock.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { allow, assertVersion, found, tenant, supervise } from '../access.js';
import { FinanceGateway } from '../finance.gateway.js';
import { PurchasesService } from '../purchases.service.js';
import { StockRepository } from '../stock.repository.js';
import { StockService } from '../stock.service.js';
import { parse, parseLines, type Body, type Section } from './kit.js';
import { allocate, loadedCost, matchInvoice } from './rules.js';
import { newRef, RetailSupport } from './support.js';

const amount = z.string().regex(/^\d{1,15}$/).transform((s) => BigInt(s));
type Po = typeof purchaseOrders.$inferSelect;

/** RFQs, three-way match, landed cost, supplier returns and performance, plus the stock screens. */
@Injectable()
export class PurchasingService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly purchases: PurchasesService,
    private readonly stock: StockRepository,
    private readonly stockService: StockService,
    private readonly finance: FinanceGateway,
    private readonly support: RetailSupport,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private async po(tx: Tx, ref: string) {
    const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.ref, ref)).for('update');
    return found(po, `Purchase order ${ref}`);
  }

  private poLines(tx: Tx, po: Po) {
    return tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.purchaseOrderId, po.id)).orderBy(purchaseOrderLines.id);
  }


  /* ── requests for quotation ── */

  readonly rfqs: Section = {
    list: (_u, q) =>
      this.tx.withTx(async (tx) => {
        const page = await paged(
          tx,
          sql`select r.ref as id, r.ref, r.status, r.closes_on as "closesOn", r.po_ref as "poRef", r.created_at as "createdAt",
                (select string_agg(s.name, ', ') from ecommerce.suppliers s where r.supplier_ids ? s.id::text) as asked,
                (select string_agg(s.name || ': ' || q.total || ' RWF in ' || q.lead_days || ' days', ' | ' order by q.total)
                   from commerce.rfq_quotes q join ecommerce.suppliers s on s.id = q.supplier_id where q.rfq_id = r.id) as quotes
              from commerce.rfqs r where r.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'closesOn', 'ref', 'status'], fallback: '-createdAt', search: ['ref', 'asked', 'poRef'], status: true },
        );
        for (const r of page.items) r.actions = r.status === 'open' ? ['quote', 'award', 'cancel'] : [];
        return page;
      }),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(z.object({ lines: z.string().max(5000), suppliers: z.string().max(1000), closesOn: z.iso.date() }), body);
      return this.tx.withTx(async (tx) => {
        const lines = parseLines(input.lines);
        const found_ = await this.support.variantsBySku(tx, lines.map((l) => l.sku));
        const ids = [];
        for (const name of input.suppliers.split(',').map((s) => s.trim()).filter(Boolean)) ids.push((await this.support.supplier(tx, name)).id);
        const ref = newRef('RFQ');
        const [row] = await tx
          .insert(rfqs)
          .values({ ...tenant(), ref, supplierIds: ids, closesOn: input.closesOn, lines: lines.map((l) => ({ variantId: found_.get(l.sku)!.variant.id, qty: l.qty })) })
          .returning();
        await this.support.audit('rfq', row!, ref, `Request for quotation ${ref}`, 'create');
        return row;
      });
    },
    verbs: {
      quote: (user, ref, body) => {
        allow(user);
        const input = parse(z.object({ supplier: z.string(), total: amount, leadDays: z.coerce.number().int().min(0).max(365), note: z.string().max(500).optional() }), body);
        return this.tx.withTx(async (tx) => {
          const supplier = await this.support.supplier(tx, input.supplier);
          return this.saveQuote(tx, ref, supplier.id, input);
        });
      },
      award: (user, ref, body) => this.award(user, ref, body),
      cancel: (user, ref) => {
        allow(user);
        return this.tx.withTx((tx) => tx.update(rfqs).set({ status: 'cancelled' }).where(and(eq(rfqs.ref, ref), eq(rfqs.status, 'open'))));
      },
    },
  };

  /** Shared by staff (on a supplier's behalf) and the supplier's own account. */
  async saveQuote(tx: Tx, rfqRef: string, supplierId: string, q: { total: bigint; leadDays: number; note?: string }) {
    const rfq = found((await tx.select().from(rfqs).where(eq(rfqs.ref, rfqRef)).for('update'))[0], 'Request for quotation');
    if (!rfq.supplierIds.includes(supplierId)) throw new AppError('not-found', 'Request for quotation not found.');
    if (rfq.status !== 'open' || rfq.closesOn < this.clock.today()) throw new AppError('conflict', 'This request is closed.');
    await tx
      .insert(rfqQuotes)
      .values({ ...tenant(), rfqId: rfq.id, supplierId, ...q })
      .onConflictDoUpdate({ target: [rfqQuotes.rfqId, rfqQuotes.supplierId], set: q });
    await this.support.audit('rfq', rfq, rfq.ref, `Quote of ${q.total} RWF received`);
    return { ok: true };
  }

  /** The winning quote becomes a PO; amount-based approval applies as for any PO. */
  private async award(user: SessionUser, ref: string, body: Body) {
    allow(user, 'create');
    const { supplier: name } = parse(z.object({ supplier: z.string() }), body);
    const plan = await this.tx.withTx(async (tx) => {
      const rfq = found((await tx.select().from(rfqs).where(eq(rfqs.ref, ref)).for('update'))[0], 'Request for quotation');
      if (rfq.status !== 'open') throw new AppError('conflict', 'Already decided.');
      const supplier = await this.support.supplier(tx, name);
      const quote = found((await tx.select().from(rfqQuotes).where(and(eq(rfqQuotes.rfqId, rfq.id), eq(rfqQuotes.supplierId, supplier.id))))[0], `Quote from ${supplier.name}`);
      // The quoted total is spread over the lines by today's cost.
      const costs = await tx.select({ id: variants.id, cost: products.cost }).from(variants).innerJoin(products, eq(products.id, variants.productId)).where(inArray(variants.id, rfq.lines.map((l) => l.variantId)));
      const shares = allocate(quote.total, rfq.lines.map((l) => (costs.find((c) => c.id === l.variantId)?.cost || 1n) * BigInt(l.qty)));
      await tx.update(rfqs).set({ status: 'awarded' }).where(eq(rfqs.id, rfq.id));
      return { supplierId: supplier.id, lines: rfq.lines.map((l, i) => ({ variantId: l.variantId, qty: l.qty, unitCost: shares[i]! / BigInt(l.qty) })) };
    });
    const { po } = await this.purchases.create(user, { ...plan, submit: true });
    await this.tx.withTx((tx) => tx.update(rfqs).set({ poRef: po.ref }).where(eq(rfqs.ref, ref)));
    return { po: po.ref };
  }

  /* ── three-way match ── */

  /** Order ↔ goods received ↔ the supplier's invoice. */
  async recordInvoice(tx: Tx, po: Po, input: { number: string; net: bigint; date?: string }) {
    const lines = await this.poLines(tx, po);
    const ordered = lines.reduce((n, l) => n + l.unitCost * BigInt(l.qty), 0n);
    const received = lines.reduce((n, l) => n + l.unitCost * BigInt(l.receivedQty), 0n);
    const [row] = await tx
      .insert(supplierInvoices)
      .values({ ...tenant(), purchaseOrderId: po.id, supplierId: po.supplierId, number: input.number, net: input.net, billedOn: input.date ?? this.clock.today(), ordered, received, status: matchInvoice(input.net, received) })
      .returning();
    await this.support.audit('supplier-invoice', row!, input.number, `Invoice ${input.number} on ${po.ref}: ${row!.status}`, 'create');
    return row!;
  }

  readonly invoices: Section = {
    list: (_u, q) =>
      this.tx.withTx(async (tx) => {
        const page = await paged(
          tx,
          sql`select i.id, i.number, p.ref as "poRef", i.ordered, i.received, i.net, i.status, i.created_at as "createdAt"
              from commerce.supplier_invoices i join ecommerce.purchase_orders p on p.id = i.purchase_order_id where i.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'net', 'number', 'status'], fallback: '-createdAt', search: ['number', 'poRef'], status: true, money: ['ordered', 'received', 'net'] },
        );
        for (const r of page.items) r.actions = r.status === 'exception' ? ['accept', 'rematch'] : [];
        return page;
      }),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(z.object({ poRef: z.string(), number: z.string().trim().min(1).max(60), net: amount, date: z.iso.date().optional() }), body);
      return this.tx.withTx(async (tx) => this.recordInvoice(tx, await this.po(tx, input.poRef), input));
    },
    verbs: {
      accept: (user, id) => {
        supervise(user);
        return this.tx.withTx(async (tx) => {
          const [row] = await tx.update(supplierInvoices).set({ status: 'accepted' }).where(and(eq(supplierInvoices.id, id), eq(supplierInvoices.status, 'exception'))).returning();
          await this.support.audit('supplier-invoice', found(row, 'Exception'), row!.number, 'Accepted a mismatched invoice');
          return row;
        });
      },
      /** After more goods arrive. */
      rematch: (user, id) => {
        allow(user);
        return this.tx.withTx(async (tx) => {
          const i = found((await tx.select().from(supplierInvoices).where(eq(supplierInvoices.id, id)).for('update'))[0], 'Invoice');
          const po = found((await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, i.purchaseOrderId)))[0], 'Purchase order');
          const received = (await this.poLines(tx, po)).reduce((n, l) => n + l.unitCost * BigInt(l.receivedQty), 0n);
          await tx.update(supplierInvoices).set({ received, status: matchInvoice(i.net, received) }).where(eq(supplierInvoices.id, i.id));
        });
      },
    },
  };

  /* ── landed cost ── */

  /**
   * Freight, duty and clearing, billed to the payee and spread over the goods of one PO. The share of
   * units still in stock raises their average cost; the share already sold goes to cost of sales.
   */
  async addLandedCost(user: SessionUser, body: unknown) {
    supervise(user);
    const input = parse(
      z.object({ poRef: z.string(), kind: z.enum(['freight', 'insurance', 'duty', 'clearing', 'other']), amount, payee: z.string().trim().min(2).max(120), invoiceNo: z.string().trim().min(1).max(60), basis: z.enum(['value', 'quantity']).default('value') }),
      body,
    );
    if (input.amount <= 0n) throw new AppError('invalid', 'Amount must be more than 0.');
    return this.tx.withTx(async (tx) => {
      const po = await this.po(tx, input.poRef);
      const lines = (await this.poLines(tx, po)).filter((l) => l.receivedQty > 0);
      if (!lines.length) throw new AppError('conflict', 'Receive the goods before adding landed cost.');
      await this.stock.lockVariants(tx, lines.map((l) => l.variantId));
      const shares = allocate(input.amount, lines.map((l) => (input.basis === 'value' ? l.unitCost : 1n) * BigInt(l.receivedQty)));
      const moved = await tx.select().from(stockMovements).where(and(eq(stockMovements.sourceId, po.id), eq(stockMovements.reason, 'receive')));
      let sold = 0n;
      for (const [i, l] of lines.entries()) {
        const levels = await tx.select().from(stockLevels).where(eq(stockLevels.variantId, l.variantId)).for('update');
        const at = moved.find((m) => m.variantId === l.variantId)?.locationId;
        const level = levels.find((x) => x.locationId === at && x.onHand > 0) ?? levels.find((x) => x.onHand > 0);
        const onHand = levels.reduce((n, x) => n + x.onHand, 0);
        const kept = (shares[i]! * BigInt(Math.min(Math.max(onHand, 0), l.receivedQty))) / BigInt(l.receivedQty);
        if (level && kept > 0n) await tx.update(stockLevels).set({ avgCost: loadedCost(level.avgCost, level.onHand, kept) }).where(eq(stockLevels.id, level.id));
        sold += shares[i]! - (level ? kept : 0n);
      }
      const bill = await this.finance.supplierBill(tx, {
        supplier: { id: po.supplierId, name: input.payee, paymentTermsDays: 0 },
        supplierRef: input.invoiceNo,
        purchaseOrder: po,
        net: input.amount,
        vat: 0n,
      });
      const [row] = await tx.insert(landedCosts).values({ ...tenant(), purchaseOrderId: po.id, kind: input.kind, amount: input.amount, basis: input.basis }).returning();
      if (sold > 0n) await this.support.journal(tx, `Landed cost on sold goods, ${po.ref}`, { type: 'landed-cost', id: row!.id, ref: po.ref }, LEDGER.cogs, LEDGER.inventory, sold);
      await this.support.audit('landed-cost', row!, po.ref, `${input.kind} ${input.amount} RWF spread over ${po.ref}`, 'create');
      return { ...row, bill: bill.ref };
    });
  }

  readonly landed: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(
          tx,
          sql`select c.id, p.ref as "poRef", c.kind, c.amount, c.basis, c.created_at as "createdAt"
              from commerce.landed_costs c join ecommerce.purchase_orders p on p.id = c.purchase_order_id where c.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'amount', 'poRef'], fallback: '-createdAt', search: ['poRef', 'kind'], money: ['amount'] },
        ),
      ),
    create: (user, body) => this.addLandedCost(user, body),
  };

  /* ── supplier returns and performance ── */

  readonly supplierReturns: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(
          tx,
          sql`select r.id, s.name as supplier, r.qty, r.amount, r.reason, r.credit_note as "creditNote", r.created_at as "createdAt"
              from commerce.supplier_returns r join ecommerce.suppliers s on s.id = r.supplier_id where r.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'amount', 'supplier'], fallback: '-createdAt', search: ['supplier', 'reason', 'creditNote'], money: ['amount'] },
        ),
      ),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(z.object({ poRef: z.string(), sku: z.string(), qty: z.coerce.number().int().positive(), reason: z.string().trim().min(3).max(300), creditNote: z.string().max(60).optional() }), body);
      return this.tx.withTx(async (tx) => {
        const po = await this.po(tx, input.poRef);
        const { variant } = (await this.support.variantsBySku(tx, [input.sku])).get(input.sku)!;
        const line = found((await this.poLines(tx, po)).find((l) => l.variantId === variant.id), 'That SKU on this order');
        const [{ returned }] = await tx.select({ returned: sql<number>`coalesce(sum(${supplierReturns.qty}), 0)`.mapWith(Number) }).from(supplierReturns).where(and(eq(supplierReturns.purchaseOrderId, po.id), eq(supplierReturns.variantId, variant.id)));
        if (input.qty > line.receivedQty - returned) throw new AppError('invalid', `At most ${line.receivedQty - returned} can go back.`);
        const value = line.unitCost * BigInt(input.qty);
        const [row] = await tx.insert(supplierReturns).values({ ...tenant(), purchaseOrderId: po.id, supplierId: po.supplierId, variantId: variant.id, qty: input.qty, amount: value, reason: input.reason, creditNote: input.creditNote }).returning();
        const [moved] = await this.stock.move(tx, [{ variantId: variant.id, qty: -input.qty, reason: 'receive', source: { type: 'purchase-order', id: po.id }, note: `Returned to supplier: ${input.reason}` }]);
        const source = { type: 'supplier-return', id: row!.id, ref: po.ref };
        // The input VAT claimed on these goods goes back too, at the rate their bills carried (landed-cost bills have none).
        const taxed = (await this.finance.billsFor(tx, [po.id])).filter((b) => b.vat > 0n);
        const net = taxed.reduce((n, b) => n + b.net, 0n);
        const vat = net ? (value * taxed.reduce((n, b) => n + b.vat, 0n) + net / 2n) / net : 0n;
        await this.finance.supplierCredit(tx, { net: value, vat, memo: `Return to supplier, ${po.ref}`, source });
        // Stock left at its average cost, the supplier credits the order price: the gap is a stock difference.
        const gap = moved!.unitCost * BigInt(input.qty) - value;
        if (gap > 0n) await this.support.journal(tx, `Cost difference on return, ${po.ref}`, source, LEDGER.stockLoss, LEDGER.inventory, gap);
        if (gap < 0n) await this.support.journal(tx, `Cost difference on return, ${po.ref}`, source, LEDGER.inventory, LEDGER.stockLoss, -gap);
        await this.support.audit('supplier-return', row!, po.ref, `Returned ${input.qty} to supplier`, 'create');
        return row;
      });
    },
  };

  readonly performance: Section = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const result = await tx.execute(sql`
          select s.id, s.name,
            count(distinct po.id)::int as orders,
            round(avg(po.received_at - po.ordered_at))::int as "leadDays",
            round(100.0 * count(distinct po.id) filter (where po.received_at <= po.expected_at) / nullif(count(distinct po.id) filter (where po.received_at is not null), 0))::int as "onTimePct",
            round(100.0 * sum(l.received_qty) filter (where po.received_at is not null) / nullif(sum(l.qty) filter (where po.received_at is not null), 0))::int as "fillPct",
            round(100.0 * sum(l.damaged_qty) / nullif(sum(l.received_qty + l.damaged_qty), 0))::int as "defectPct"
          from ecommerce.suppliers s
          join ecommerce.purchase_orders po on po.supplier_id = s.id and po.status <> 'cancelled'
          join ecommerce.purchase_order_lines l on l.purchase_order_id = po.id
          where s.company_id = ${tenant().companyId}
          group by s.id, s.name order by s.name`);
        return (result as unknown as { rows: (Record<string, unknown> & { id: string })[] }).rows;
      }),
  };

  /* ── stock screens ── */

  async confirm(tx: Tx, po: Po, deliveryDate: string, note: string | undefined, ifMatch?: number) {
    assertVersion(po, ifMatch);
    if (po.status !== 'sent' && po.status !== 'partially-received') throw new AppError('conflict', 'This order is not waiting for confirmation.');
    await tx.insert(poConfirmations).values({ ...tenant(), purchaseOrderId: po.id, deliveryDate, note });
    await tx.update(purchaseOrders).set({ expectedAt: deliveryDate }).where(eq(purchaseOrders.id, po.id));
    await this.support.audit('purchase-order', po, po.ref, `Supplier confirmed delivery on ${deliveryDate}`);
  }

  readonly reorder: Section = {
    list: async () => (await this.stockService.reorder()).items.map((r) => ({ ...r, id: `${r.variantId}_${r.locationId}` })),
    verbs: {
      /** A draft PO to the product's own supplier, to review and send. */
      draft: async (user, id) => {
        const [variantId] = id.split('_');
        const row = found((await this.stockService.reorder()).items.find((r) => `${r.variantId}_${r.locationId}` === id), 'Reorder suggestion');
        const [p] = await this.tx.withTx((tx) => tx.select({ supplierId: products.supplierId, cost: products.cost }).from(variants).innerJoin(products, eq(products.id, variants.productId)).where(eq(variants.id, variantId!)));
        const { po } = await this.purchases.create(user, { supplierId: p!.supplierId, lines: [{ variantId: variantId!, qty: row.suggestedQty, unitCost: p!.cost }], submit: false });
        return { po: po.ref };
      },
    },
  };

  /** Dead stock and ageing: what is on hand, what it cost, and when it last sold. */
  readonly ageing: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(
          tx,
          sql`select x.*, coalesce(floor(extract(epoch from (${this.clock.now().toISOString()}::timestamptz - coalesce(x."lastSold", x."lastReceived"))) / 86400), 99999)::int as "idleDays",
                case when coalesce(x."lastSold", x."lastReceived") is null or coalesce(x."lastSold", x."lastReceived") <= ${this.clock.now().toISOString()}::timestamptz - interval '90 days' then 'dead'
                     when coalesce(x."lastSold", x."lastReceived") <= ${this.clock.now().toISOString()}::timestamptz - interval '30 days' then 'slow' else 'moving' end as status
              from (select v.id, v.sku, p.name, sum(l.on_hand)::int as "onHand", sum(l.on_hand * l.avg_cost)::bigint as value,
                  (select max(m.at) from ecommerce.stock_movements m where m.variant_id = v.id and m.reason = 'sale') as "lastSold",
                  (select max(m.at) from ecommerce.stock_movements m where m.variant_id = v.id and m.reason in ('receive', 'opening')) as "lastReceived"
                from stock.stock_levels l join ecommerce.variants v on v.id = l.variant_id join ecommerce.products p on p.id = v.product_id
                where l.company_id = ${tenant().companyId} group by v.id, v.sku, p.name having sum(l.on_hand) > 0) x`,
          q,
          { sorts: ['idleDays', 'value', 'name', 'onHand'], fallback: '-idleDays', search: ['name', 'sku'], status: true, money: ['value'] },
        ),
      ),
  };

  private async place(tx: Tx, name: string) {
    return found((await tx.select().from(locations).where(sql`lower(${locations.name}) = lower(${name})`).limit(1))[0], `Location ${name}`);
  }

  readonly transfers: Section = {
    list: (_u, q) =>
      this.tx.withTx(async (tx) => {
        const page = await paged(
          tx,
          sql`select t.ref as id, t.ref, f.name as "from", d.name as "to", t.status, t.created_at as "createdAt"
              from stock.stock_transfers t join locations.locations f on f.id = t.from_id join locations.locations d on d.id = t.to_id where t.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'ref', 'status'], fallback: '-createdAt', search: ['ref', 'from', 'to'], status: true },
        );
        for (const r of page.items) r.actions = r.status === 'requested' ? ['dispatch', 'cancel'] : r.status === 'dispatched' ? ['receive'] : [];
        return page;
      }),
    create: async (user, body) => {
      const input = parse(z.object({ from: z.string(), to: z.string(), lines: z.string().max(5000), note: z.string().max(500).optional() }), body);
      const resolved = await this.tx.withTx(async (tx) => {
        const lines = parseLines(input.lines);
        const hits = await this.support.variantsBySku(tx, lines.map((l) => l.sku));
        return { fromId: (await this.place(tx, input.from)).id, toId: (await this.place(tx, input.to)).id, note: input.note, lines: lines.map((l) => ({ variantId: hits.get(l.sku)!.variant.id, qty: l.qty })) };
      });
      if (resolved.fromId === resolved.toId) throw new AppError('invalid', 'Choose two different locations.');
      return this.stockService.requestTransfer(user, resolved);
    },
    verbs: {
      dispatch: (u, ref) => this.stockService.dispatch(u, ref),
      receive: (u, ref) => this.stockService.receive(u, ref, { lines: [] }),
      cancel: (u, ref) => this.stockService.cancelTransfer(u, ref),
    },
  };

  readonly counts: Section = {
    list: (_u, q) =>
      this.tx.withTx(async (tx) => {
        const page = await paged(
          tx,
          sql`select c.ref as id, c.ref, l.name as location, c.status, c.created_at as "createdAt"
              from stock.stock_counts c join locations.locations l on l.id = c.location_id where c.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'ref', 'status'], fallback: '-createdAt', search: ['ref', 'location'], status: true },
        );
        const next: Record<string, string[]> = { planned: ['start', 'cancel'], counting: ['submit', 'cancel'], variance: ['approve', 'cancel'] };
        for (const r of page.items) r.actions = next[r.status as string] ?? [];
        return page;
      }),
    create: async (user, body) => {
      const input = parse(z.object({ location: z.string() }), body);
      const at = await this.tx.withTx((tx) => this.place(tx, input.location));
      return this.stockService.planCount(user, { locationId: at.id });
    },
    verbs: {
      start: (u, ref) => this.stockService.startCount(u, ref),
      submit: (u, ref) => this.stockService.submitCount(u, ref),
      approve: (u, ref) => this.stockService.approveCount(u, ref),
      cancel: (u, ref) => this.stockService.cancelCount(u, ref),
    },
  };

  readonly batches: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(
          tx,
          sql`select b.id, b.code, p.name as product, v.sku, l.name as location, b.qty, b.expires_on as "expiresOn", coalesce(b.expires_on, '9999-12-31') as expiry
              from stock.batches b join ecommerce.variants v on v.id = b.variant_id join ecommerce.products p on p.id = v.product_id join locations.locations l on l.id = b.location_id
              where b.company_id = ${tenant().companyId} and b.qty > 0`,
          q,
          { sorts: ['expiry', 'qty', 'product'], fallback: 'expiry', search: ['code', 'product', 'sku', 'location'] },
        ),
      ),
  };

  readonly serials: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(
          tx,
          sql`select s.id, s.serial, p.name as product, v.sku, s.status, s.created_at as "createdAt"
              from stock.serials s join ecommerce.variants v on v.id = s.variant_id join ecommerce.products p on p.id = v.product_id where s.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'serial', 'product'], fallback: '-createdAt', search: ['serial', 'product', 'sku'], status: true },
        ),
      ),
  };

  /* ── shop settings ── */

  readonly settings: Section = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const [s] = await tx.select().from(shopSettings);
        return [{ id: 'shop', countVarianceLimit: s?.countVarianceLimit ?? BigInt(STOCK_WRITE_OFF_THRESHOLD), courierUrl: s?.courierUrl, courier: s?.courierUrl && s.courierKey ? 'Courier API' : 'Simulator' }];
      }),
    verbs: {
      /** A blank courier address goes back to the simulator; a blank key keeps the old one. */
      edit: (user, _id, body) => {
        supervise(user);
        const input = parse(
          z.object({
            // The approval ladder doesn't route stock differences below this.
            countVarianceLimit: amount.refine((n) => n >= BigInt(STOCK_WRITE_OFF_THRESHOLD), `At least ${STOCK_WRITE_OFF_THRESHOLD} RWF`).optional(),
            courierUrl: z.url({ protocol: /^https$/ }).max(300).optional(),
            courierKey: z.string().min(8).max(300).optional(),
            useSimulator: z.string().optional(),
          }),
          body,
        );
        const set = {
          countVarianceLimit: input.countVarianceLimit,
          courierUrl: input.useSimulator ? null : input.courierUrl,
          courierKey: input.useSimulator ? null : input.courierKey && encrypt(this.config.get('PII_KEY', { infer: true }), input.courierKey),
        };
        return this.tx.withTx(async (tx) => {
          const [row] = await tx
            .insert(shopSettings)
            .values({ ...tenant(), ...set, courierUrl: set.courierUrl ?? null, courierKey: set.courierKey ?? null })
            .onConflictDoUpdate({ target: shopSettings.companyId, set: { ...set, updatedAt: this.clock.now() } })
            .returning({ id: shopSettings.id });
          await this.support.audit('shop-settings', row!, 'settings', 'Shop settings changed');
        });
      },
    },
  };
}
