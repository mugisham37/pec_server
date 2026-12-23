import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { products, purchaseOrderLines, purchaseOrders, stockMovements, suppliers, variants } from '../database/schema/ecommerce.js';
import { bills } from '../database/schema/finance.js';
import { approvals } from '../database/schema/operations.js';
import { users } from '../database/schema/identity.js';
import { addDays } from '../domain/dates.js';
import { ApprovalHandlerRegistry } from '../shared/approvals/handlers.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { toPage } from '../shared/pagination.js';
import { SearchService } from '../shared/search/search.service.js';
import { allow, DEPT, found, seesCost, tenant } from './access.js';
import { receiptBill } from './ecommerce.rules.js';
import type { createPoBody, purchasesQuery, receivePoBody } from './ecommerce.schemas.js';
import { FinanceGateway } from './finance.gateway.js';
import { ProductsService } from './products.service.js';
import { StockRepository } from './stock.repository.js';
import { view } from './views.js';
import { keyset, like } from '../real-estate/keyset.js';

type Po = typeof purchaseOrders.$inferSelect;
type Line = typeof purchaseOrderLines.$inferSelect;
const fmt = (n: bigint) => n.toLocaleString('en-US');
const poTotal = (lines: Pick<Line, 'qty' | 'unitCost'>[]) => lines.reduce((s, l) => s + BigInt(l.qty) * l.unitCost, 0n);
const shortOf = (l: Pick<Line, 'qty' | 'receivedQty' | 'damagedQty'>) => Math.max(0, l.qty - l.receivedQty - l.damagedQty);

@Injectable()
export class PurchasesService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly search: SearchService,
    private readonly stock: StockRepository,
    private readonly productsService: ProductsService,
    private readonly finance: FinanceGateway,
    private readonly approvalsService: ApprovalsService,
    private readonly handlers: ApprovalHandlerRegistry,
  ) {}

  onModuleInit() {
    const decide = async (tx: Tx, poId: string, approved: boolean, by: string) => {
      const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.id, poId)).for('update');
      if (po?.status !== 'pending-approval') return;
      const now = this.clock.now();
      await tx
        .update(purchaseOrders)
        .set({ ...(approved ? { status: 'sent' as const, approvedAt: now, approvedById: by, sentAt: now } : { status: 'draft' as const }), version: po.version + 1 })
        .where(eq(purchaseOrders.id, po.id));
    };
    this.handlers.register({ type: 'purchase-order', onApproved: (tx, id, by) => decide(tx, id, true, by), onRejected: (tx, id, by) => decide(tx, id, false, by) });
  }

  private async locked(tx: Tx, ref: string): Promise<Po> {
    const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.ref, ref)).for('update');
    return found(po, `Purchase order ${ref}`);
  }

  private linesOf(tx: Tx, poId: string) {
    return tx.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.purchaseOrderId, poId)).orderBy(purchaseOrderLines.id);
  }

  private record(po: Po, summary: string, action: 'create' | 'update' = 'update') {
    return this.audit.record({ action, entity: 'purchase-order', entityId: po.id, entityRef: po.ref, summary });
  }

  private async views(tx: Tx, rows: Po[]) {
    const ids = rows.map((p) => p.id);
    const lines = ids.length
      ? await tx
          .select({ line: purchaseOrderLines, sku: variants.sku, productId: products.id, productName: products.name, category: products.category, image: products.image })
          .from(purchaseOrderLines)
          .innerJoin(variants, eq(variants.id, purchaseOrderLines.variantId))
          .innerJoin(products, eq(products.id, variants.productId))
          .where(inArray(purchaseOrderLines.purchaseOrderId, ids))
          .orderBy(purchaseOrderLines.id)
      : [];
    const from = rows.length ? await tx.select().from(suppliers).where(inArray(suppliers.id, rows.map((p) => p.supplierId))) : [];
    const billed = ids.length ? await this.finance.billsFor(tx, ids) : [];
    const today = this.clock.today();
    return rows.map((po) => {
      const mine = lines.filter((l) => l.line.purchaseOrderId === po.id);
      const ordered = mine.reduce((s, l) => s + l.line.qty, 0);
      const received = mine.reduce((s, l) => s + l.line.receivedQty, 0);
      const supplier = from.find((s) => s.id === po.supplierId);
      return {
        po: view(po),
        supplier: supplier && view(supplier),
        total: poTotal(mine.map((l) => l.line)),
        receivedValue: mine.reduce((s, l) => s + BigInt(l.line.receivedQty) * l.line.unitCost, 0n),
        receivedPct: ordered ? received / ordered : 0,
        items: mine.map((l) => ({ line: view(l.line), productId: l.productId, productName: l.productName, category: l.category, image: l.image, sku: l.sku })),
        bills: billed.filter((b) => b.sourceId === po.id).map(view),
        overdue: (po.status === 'sent' || po.status === 'partially-received') && po.expectedAt < today,
      };
    });
  }

  /** Totals carry unit costs, so shop staff get the rows without money. */
  private redact(v: Awaited<ReturnType<PurchasesService['views']>>[number], cost: boolean) {
    if (cost) return v;
    const { total: _t, receivedValue: _r, bills: _b, items, ...rest } = v;
    return { ...rest, items: items.map(({ line, ...i }) => ({ ...i, line: { ...line, unitCost: undefined } })) };
  }

  list(user: SessionUser, q: z.output<typeof purchasesQuery>) {
    const supplier = sql`(select s.name from ecommerce.suppliers s where s.id = ${purchaseOrders.supplierId})`;
    const lineSum = sql`coalesce((select sum(l.qty * l.unit_cost) from ecommerce.purchase_order_lines l where l.purchase_order_id = ${purchaseOrders.id}), 0)`;
    return this.tx.withTx(async (tx) => {
      const cost = seesCost(user);
      const needle = q.q ? like(q.q) : undefined;
      // Everything but the status tab, so each tab can show its count.
      const base = and(
        q.supplierId ? eq(purchaseOrders.supplierId, q.supplierId) : undefined,
        q.supplier?.length ? inArray(purchaseOrders.supplierId, q.supplier) : undefined,
        needle
          ? or(
              ilike(purchaseOrders.ref, needle),
              sql`${supplier} ilike ${needle}`,
              sql`exists (select 1 from ecommerce.purchase_order_lines l join ecommerce.variants v on v.id = l.variant_id join ecommerce.products p on p.id = v.product_id where l.purchase_order_id = ${purchaseOrders.id} and p.name ilike ${needle})`,
            )
          : undefined,
      );
      const where = and(base, q.status ? eq(purchaseOrders.status, q.status) : undefined);
      const k = keyset(q, { ref: purchaseOrders.ref, supplier, expected: purchaseOrders.expectedAt, status: sql`${purchaseOrders.status}::text`, ...(cost && { total: lineSum }) }, '-ref', purchaseOrders.id);
      const rows = await tx.select({ row: purchaseOrders, id: purchaseOrders.id, key: k.key }).from(purchaseOrders).where(and(where, k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const paged = k.page(rows, q.limit);
      const page = { nextCursor: paged.nextCursor, items: paged.items.map((r) => r.row) };
      const n = sql<number>`count(*)`.mapWith(Number);
      const tabs = await tx.select({ status: purchaseOrders.status, n }).from(purchaseOrders).where(base).groupBy(purchaseOrders.status);
      const [{ total }] = await tx.select({ total: n }).from(purchaseOrders).where(where);
      // Open orders, aggregated: what's still due is ordered minus received, at PO cost.
      const stillDue = sql.raw(`coalesce((select sum((l.qty - l.received_qty) * l.unit_cost) from ecommerce.purchase_order_lines l where l.purchase_order_id = ecommerce.purchase_orders.id), 0)`);
      const late = sql`${purchaseOrders.status} in ('sent', 'partially-received') and ${purchaseOrders.expectedAt} < ${this.clock.today()}::date`;
      const [open] = await tx
        .select({
          open: sql<number>`count(*)`.mapWith(Number),
          awaiting: sql<number>`count(*) filter (where ${purchaseOrders.status} = 'pending-approval')`.mapWith(Number),
          overdue: sql<number>`count(*) filter (where ${late})`.mapWith(Number),
          openValue: sql<string>`coalesce(sum(${stillDue}), 0)`,
          overdueValue: sql<string>`coalesce(sum(${stillDue}) filter (where ${late}), 0)`,
        })
        .from(purchaseOrders)
        .where(inArray(purchaseOrders.status, ['sent', 'partially-received', 'pending-approval']));
      const month = this.clock.today().slice(0, 7);
      const [received] = await tx
        .select({
          units: sql<number>`coalesce(sum(${stockMovements.qty}), 0)`.mapWith(Number),
          value: sql<string>`coalesce(sum(${stockMovements.qty} * (select l.unit_cost from ecommerce.purchase_order_lines l where l.purchase_order_id = ecommerce.stock_movements.source_id and l.variant_id = ecommerce.stock_movements.variant_id limit 1)), 0)`,
        })
        .from(stockMovements)
        .where(and(eq(stockMovements.sourceType, 'purchase-order'), sql`to_char(${stockMovements.at} at time zone 'Africa/Kigali', 'YYYY-MM') = ${month}`));
      const from = await tx.select().from(suppliers).orderBy(suppliers.name);
      // shortcut: newest 100 PO bills in one go; page them with the supplier bills past that.
      const billed = cost
        ? await tx
            .select({ bill: bills, po: { ref: purchaseOrders.ref, supplierId: purchaseOrders.supplierId } })
            .from(bills)
            .innerJoin(purchaseOrders, eq(purchaseOrders.id, bills.sourceId))
            .where(eq(bills.sourceType, 'purchase-order'))
            .orderBy(desc(bills.billDate), desc(bills.id))
            .limit(100)
        : [];
      return {
        ...page,
        items: (await this.views(tx, page.items)).map((v) => this.redact(v, cost)),
        total,
        counts: { all: tabs.reduce((s, t) => s + t.n, 0), ...Object.fromEntries(tabs.map((t) => [t.status, t.n])) },
        kpis: {
          open: open!.open,
          awaiting: open!.awaiting,
          overdue: open!.overdue,
          receivedUnits: received.units,
          ...(cost && { openValue: BigInt(open!.openValue), overdueValue: BigInt(open!.overdueValue), receivedValue: BigInt(received.value) }),
        },
        suppliers: from.map(view),
        bills: billed.map((b) => ({ bill: view(b.bill), po: b.po })),
        seesCost: cost,
      };
    });
  }

  get(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const po = found((await tx.select().from(purchaseOrders).where(eq(purchaseOrders.ref, ref)))[0], `Purchase order ${ref}`);
      const [v] = await this.views(tx, [po]);
      const cost = seesCost(user);
      const stocked = v.items.length ? await tx.select().from(products).where(inArray(products.id, v.items.map((i) => i.productId))) : [];
      const steps = await tx.select().from(approvals).where(and(eq(approvals.subjectType, 'purchase-order'), eq(approvals.subjectId, po.id))).orderBy(desc(approvals.id));
      const [approver] = po.approvedById ? await tx.select({ name: users.name }).from(users).where(eq(users.id, po.approvedById)) : [];
      return { ...this.redact(v, cost), stock: await this.productsService.withStock(tx, stocked, cost), approvals: steps.map(view), approverName: approver?.name };
    });
  }

  /** Within the requester's own limit a PO goes straight to the supplier, else it follows the approval route. */
  private async submitInTx(tx: Tx, user: SessionUser, po: Po, lines: Pick<Line, 'qty' | 'unitCost'>[], supplierName: string) {
    const amount = poTotal(lines);
    let direct = user.approvalLimit === null || amount <= BigInt(user.approvalLimit);
    let route: string[] = [];
    if (!direct) {
      ({ route } = await this.approvalsService.submit(tx, {
        subjectType: 'purchase-order',
        subjectId: po.id,
        subjectRef: po.ref,
        title: `Restock – ${lines.reduce((s, l) => s + l.qty, 0)} pcs from ${supplierName}`,
        amount,
        departmentId: DEPT,
        requesterId: user.userId,
      }));
      direct = !route.length;
    }
    const now = this.clock.now();
    const [next] = await tx
      .update(purchaseOrders)
      .set({ ...(direct ? { status: 'sent' as const, approvedAt: now, approvedById: user.userId, sentAt: now } : { status: 'pending-approval' as const }), version: po.version + 1 })
      .where(eq(purchaseOrders.id, po.id))
      .returning();
    return { po: next, amount, route, sent: direct };
  }

  create(user: SessionUser, input: z.output<typeof createPoBody>) {
    allow(user, 'create');
    return this.tx.withTx(async (tx) => {
      const supplier = found((await tx.select().from(suppliers).where(eq(suppliers.id, input.supplierId)))[0], 'Supplier');
      if (new Set(input.lines.map((l) => l.variantId)).size !== input.lines.length) throw new AppError('invalid', 'List each product once.');
      await this.stock.lockVariants(tx, input.lines.map((l) => l.variantId));
      const t = tenant();
      const ref = await this.numbering.next(tx, t.companyId, 'purchase-order');
      const today = this.clock.today();
      let [po] = await tx
        .insert(purchaseOrders)
        .values({ ...t, ref, supplierId: supplier.id, orderedAt: today, expectedAt: input.expectedAt ?? addDays(today, supplier.leadTimeDays ?? 7) })
        .returning();
      await tx.insert(purchaseOrderLines).values(input.lines.map((l) => ({ ...t, ...l, purchaseOrderId: po.id })));
      let route: string[] = [];
      if (input.submit) ({ po, route } = await this.submitInTx(tx, user, po, input.lines, supplier.name));
      await this.search.index(tx, { entityType: 'purchase-order', entityId: po.id, title: `${ref} · ${supplier.name}`, href: `/ecommerce/purchases/${ref}`, module: 'ecommerce', departmentId: DEPT });
      await this.record(po, `${ref} for ${fmt(poTotal(input.lines))} RWF to ${supplier.name}`, 'create');
      return { po: view(po), amount: poTotal(input.lines), route };
    });
  }

  submit(user: SessionUser, ref: string) {
    allow(user, 'create');
    return this.tx.withTx(async (tx) => {
      const po = await this.locked(tx, ref);
      if (po.status !== 'draft') throw new AppError('conflict', 'Only drafts can be submitted.');
      const [supplier] = await tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, po.supplierId));
      const { sent, route } = await this.submitInTx(tx, user, po, await this.linesOf(tx, po.id), supplier.name);
      await this.record(po, sent ? `Sent ${po.ref} to ${supplier.name}` : `Submitted ${po.ref} for approval`);
      return { sent, route };
    });
  }

  cancel(user: SessionUser, ref: string, reason: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const po = await this.locked(tx, ref);
      if ((await this.linesOf(tx, po.id)).some((l) => l.receivedQty > 0))
        throw new AppError('conflict', 'Goods were already received on this PO. Close it by receiving with back-order off.');
      if (po.status === 'cancelled' || po.status === 'received') throw new AppError('conflict', `This PO is already ${po.status}.`);
      await this.approvalsService.cancel(tx, 'purchase-order', po.id);
      const [next] = await tx.update(purchaseOrders).set({ status: 'cancelled', cancelledAt: this.clock.now(), version: po.version + 1 }).where(eq(purchaseOrders.id, po.id)).returning();
      await this.record(po, `Cancelled ${po.ref}: ${reason}`);
      return view(next);
    });
  }

  /**
   * Good units (arrived − damaged) go into stock and onto a supplier bill; damaged ones are never
   * paid for. With back-order on, short units stay expected.
   */
  receive(user: SessionUser, ref: string, input: z.output<typeof receivePoBody>) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const po = await this.locked(tx, ref);
      if (po.status !== 'sent' && po.status !== 'partially-received')
        throw new AppError('conflict', po.status === 'pending-approval' ? 'This PO is still waiting for approval.' : `A ${po.status} PO can't be received.`);
      const lines = await this.linesOf(tx, po.id);
      if (input.lines.some((l) => l.damaged > l.arrived)) throw new AppError('invalid', "Damaged can't exceed received.");
      if (input.lines.every((l) => l.arrived === 0)) throw new AppError('invalid', 'Received 0 for all lines — nothing to confirm.');
      if (new Set(input.lines.map((l) => l.variantId)).size !== input.lines.length || input.lines.some((l) => !lines.some((x) => x.variantId === l.variantId)))
        throw new AppError('invalid', 'Each received line must match one line of this purchase order.');
      const over = input.lines.some((l) => l.arrived > shortOf(lines.find((x) => x.variantId === l.variantId)!));
      if (over && !input.note) throw new AppError('invalid', 'More arrived than ordered. Add a note to accept the over-delivery.');

      const received = lines.map((pl) => {
        const r = input.lines.find((x) => x.variantId === pl.variantId) ?? { arrived: 0, damaged: 0 };
        const good = r.arrived - r.damaged;
        const track = input.lines.find((x) => x.variantId === pl.variantId);
        return { ...pl, good, batch: track?.batch, serials: track?.serials, damaged: r.damaged, receivedQty: pl.receivedQty + good, damagedQty: pl.damagedQty + r.damaged };
      });
      for (const l of received)
        await tx.update(purchaseOrderLines).set({ receivedQty: l.receivedQty, damagedQty: l.damagedQty }).where(eq(purchaseOrderLines.id, l.id));
      // Damaged units did arrive (the supplier credits them), so they don't count as short.
      const short = received.reduce((s, l) => s + shortOf(l), 0);
      const status = short === 0 || !input.backOrder ? ('received' as const) : ('partially-received' as const);
      await this.stock.move(
        tx,
        received.map((l) => ({ variantId: l.variantId, qty: l.good, reason: 'receive' as const, unitCost: l.unitCost, locationId: input.locationId, batch: l.batch, serials: l.serials, source: { type: 'purchase-order' as const, id: po.id }, note: input.note || undefined })),
      );
      const amounts = receiptBill(received);
      const [supplier] = await tx.select().from(suppliers).where(eq(suppliers.id, po.supplierId));
      // A supplier invoice number already billed is a unique violation → 409.
      const bill =
        amounts.net > 0n
          ? await this.finance.supplierBill(tx, { supplier, supplierRef: input.supplierInvoiceNo, purchaseOrder: po, net: amounts.net, vat: amounts.vat })
          : undefined;
      const [next] = await tx
        .update(purchaseOrders)
        .set({ status, receivedAt: this.clock.today(), backOrder: input.backOrder, billId: po.billId ?? bill?.id, version: po.version + 1 })
        .where(eq(purchaseOrders.id, po.id))
        .returning();
      const added = received.reduce((s, l) => s + l.good, 0);
      const damaged = received.reduce((s, l) => s + l.damaged, 0);
      await this.record(po, `Received ${added} units on ${po.ref}${damaged ? ` (${damaged} damaged, not billed)` : ''}`);
      return { po: view(next), status, added, damaged, short, ...(seesCost(user) && { bill }) };
    });
  }

  reportProblem(user: SessionUser, ref: string, message: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const po = await this.locked(tx, ref);
      const [supplier] = await tx.select({ name: suppliers.name }).from(suppliers).where(eq(suppliers.id, po.supplierId));
      await this.audit.record({ action: 'update', entity: 'purchase-order', entityId: po.id, entityRef: po.ref, summary: 'Problem reported to supplier', diff: { comment: [null, message] } });
      return { supplier: supplier.name };
    });
  }
}
