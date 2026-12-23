import { Injectable } from '@nestjs/common';
import { and, eq, ilike, inArray, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { customers, orderLines, orders, products, returnLines, returns, variants } from '../database/schema/ecommerce.js';
import { invoices, transactions } from '../database/schema/finance.js';
import { users } from '../database/schema/identity.js';
import type { PaymentMethod } from '../domain/common.js';
import { REFUND_THRESHOLD } from '../domain/rules.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { SearchService } from '../shared/search/search.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { allow, assertVersion, DEPT, found, seesCost, tenant, UNDO_MINUTES } from './access.js';
import { addMinutes, discountTooBig, hasBigDiscount, lineTotal, LIVE, moveBlocker, normalizeRwPhone, PIPELINE, totalOf } from './ecommerce.rules.js';
import type { draftBody, ordersQuery, paymentBody, placeBody, riderBody } from './ecommerce.schemas.js';
import './ecommerce.events.js';
import { FinanceGateway } from './finance.gateway.js';
import { OrdersRepository, type Order } from './orders.repository.js';
import { PartiesService } from './parties.service.js';
import { returnStoredValue, storedTotal, storedValueOf } from './stored-value.js';
import { StockRepository } from './stock.repository.js';
import { view } from './views.js';
import { keyset, like } from '../real-estate/keyset.js';

const fmt = (n: bigint) => n.toLocaleString('en-US');
const WALLETS: PaymentMethod[] = ['momo', 'airtel'];
/** Fields a status / rider / delay change can put back. */
const UNDOABLE = ['status', 'reserved', 'confirmedAt', 'packedAt', 'dispatchedAt', 'deliveredAt', 'riderName', 'eta', 'wasEta', 'delayNote'] as const;
const STAMPED = ['confirmedAt', 'packedAt', 'dispatchedAt', 'deliveredAt'] as const;
type Undo = { at: string; movedStock: boolean; paymentStatus: string; prev: Partial<Record<(typeof UNDOABLE)[number], unknown>> };

@Injectable()
export class OrdersService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly notify: NotifyService,
    private readonly outbox: OutboxService,
    private readonly search: SearchService,
    private readonly stock: StockRepository,
    private readonly repo: OrdersRepository,
    private readonly parties: PartiesService,
    private readonly finance: FinanceGateway,
  ) {}

  /** The order row, locked until the transaction ends. */
  private async locked(tx: Tx, ref: string): Promise<Order> {
    const [o] = await tx.select().from(orders).where(eq(orders.ref, ref)).for('update');
    return found(o, `Order ${ref}`);
  }

  private async save(tx: Tx, o: Order, set: Partial<Order>): Promise<Order> {
    const [next] = await tx.update(orders).set({ ...set, version: o.version + 1 }).where(eq(orders.id, o.id)).returning();
    return next;
  }

  private record(o: Order, summary: string, diff?: Record<string, [unknown, unknown]>, action: 'create' | 'update' = 'update') {
    return this.audit.record({ action, entity: 'order', entityId: o.id, entityRef: o.ref, summary, diff });
  }

  private async customerOf(tx: Tx, o: Order) {
    const [c] = o.customerId ? await tx.select().from(customers).where(eq(customers.id, o.customerId)) : [];
    return c && this.parties.customerView(c);
  }

  private async one(tx: Tx, o: Order) {
    const [v] = await this.repo.views(tx, [o]);
    return { ...v, customer: await this.customerOf(tx, o) };
  }

  private sms(tx: Tx, phone: string | null | undefined, text: string) {
    return phone ? this.outbox.enqueue(tx, { type: 'shop.sms', payload: { phone, text } }) : Promise.resolve();
  }

  private saleMoves(o: Order, lines: { variantId: string; qty: number }[], sign: 1 | -1, reason: 'sale' | 'cancel') {
    return lines.map((l) => ({ variantId: l.variantId, qty: sign * l.qty, reason, source: { type: 'order' as const, id: o.id } }));
  }

  /**
   * An order from the shared checkout, priced there. It waits unpaid and unreserved (the checkout
   * hold keeps the stock) until `confirmOnline`.
   */
  async createOnline(
    tx: Tx,
    input: {
      lines: { variantId: string; qty: number; unitPrice: bigint }[];
      discount: bigint;
      discountReason?: string;
      deliveryFee: bigint;
      buyer: { name: string; phone: string; email?: string };
      channel: Order['channel'];
      method: Order['paymentMethod'];
      pickup: boolean;
      area: string;
      address?: string;
      slot?: string;
    },
  ) {
    const { companyId, userId } = CompanyContext.require();
    const customerId = await this.parties.findOrCreateBuyer(tx, input.buyer, input.area);
    const t = { companyId, createdBy: userId };
    const ref = await this.numbering.next(tx, companyId, 'order');
    const [o] = await tx
      .insert(orders)
      .values({
        ...t,
        ref,
        customerId,
        status: 'pending',
        reserved: false,
        channel: input.channel,
        paymentMethod: input.method,
        deliveryFee: input.deliveryFee,
        discount: input.discount,
        discountReason: input.discountReason,
        pickup: input.pickup,
        deliveryArea: input.area,
        address: input.address,
        slot: input.slot,
        payerPhone: input.buyer.phone,
        smsConfirm: true,
        placedAt: this.clock.now(),
      })
      .returning();
    await tx.insert(orderLines).values(input.lines.map((l) => ({ ...t, orderId: o.id, ...l })));
    await this.search.index(tx, { entityType: 'order', entityId: o.id, title: `${o.ref} · ${input.buyer.name}`, href: `/ecommerce/orders?order=${o.ref}`, module: 'ecommerce', departmentId: DEPT });
    await this.record(o, `Online order ${ref} waiting for payment`, undefined, 'create');
    return o;
  }

  /**
   * Payment arrived for a checkout order: take the stock and book the sale. `ok: false` when the order
   * can no longer be fulfilled, so the payment must be refunded.
   */
  async confirmOnline(tx: Tx, orderId: string, pay: { method: PaymentMethod; amount: bigint; reference?: string }) {
    const o = found((await tx.select().from(orders).where(eq(orders.id, orderId)).for('update'))[0], 'Order');
    if (o.paymentStatus === 'paid') return { ok: true as const, ref: o.ref };
    if (o.status !== 'pending') return { ok: false as const, ref: o.ref, reason: `Order ${o.ref} is ${o.status}.` };
    const money = await this.repo.plainLines(tx, o);
    const total = totalOf(money);
    const stored = storedTotal(await storedValueOf(tx, o.ref));
    if (pay.amount + stored !== total) return { ok: false as const, ref: o.ref, reason: `Paid ${fmt(pay.amount)} but ${o.ref} costs ${fmt(total)} RWF.` };
    let reserved = true;
    try {
      await this.stock.move(tx, this.saleMoves(o, money.lines, -1, 'sale'));
    } catch (error) {
      if (!(error instanceof AppError) || error.code !== 'conflict') throw error;
      reserved = false;
    }
    const customer = await this.customerOf(tx, o);
    const source = { type: 'order', id: o.id, ref: o.ref };
    if (stored) await this.finance.storedSale(tx, stored, `Points and cards on ${o.ref}`, source);
    const transactionId = pay.amount ? await this.finance.sale(tx, {
      method: pay.method,
      amount: pay.amount,
      memo: `Order ${o.ref}`,
      source: { type: 'order', id: o.id, ref: o.ref },
      counterparty: customer?.name ?? 'Online customer',
      reference: pay.reference,
    }) : undefined;
    const now = this.clock.now();
    const next = await this.save(tx, o, {
      paymentStatus: 'paid',
      paidAt: now,
      paymentRef: pay.reference,
      transactionId,
      reserved,
      ...(reserved ? { status: 'confirmed' as const, confirmedAt: now } : { note: 'Paid, but stock ran out. Restock or refund.' }),
    });
    await this.sms(tx, customer?.phone, `PEC order ${o.ref} paid: ${fmt(total)} RWF. Thank you.`);
    await this.record(next, `Online payment of ${fmt(total)} RWF for ${o.ref}`, { paymentStatus: ['unpaid', 'paid'] });
    return { ok: true as const, ref: o.ref };
  }

  /** Cash on delivery ordered online: the stock is taken now, the money is collected at the door. */
  async confirmCod(tx: Tx, orderId: string) {
    const o = found((await tx.select().from(orders).where(eq(orders.id, orderId)).for('update'))[0], 'Order');
    const money = await this.repo.plainLines(tx, o);
    await this.stock.move(tx, this.saleMoves(o, money.lines, -1, 'sale'));
    const next = await this.save(tx, o, { status: 'confirmed', confirmedAt: this.clock.now(), reserved: true, paymentMethod: 'cod' });
    await this.record(next, `${o.ref} confirmed, cash on delivery`, { status: ['pending', 'confirmed'] });
  }

  async expireOnline(tx: Tx, orderId: string) {
    const [o] = await tx.select().from(orders).where(eq(orders.id, orderId)).for('update');
    if (!o || o.status !== 'pending' || o.paymentStatus !== 'unpaid') return;
    const next = await this.save(tx, o, { status: 'cancelled', note: 'Cancelled: not paid in time' });
    await returnStoredValue(tx, o.ref);
    await this.record(next, `${o.ref} expired unpaid`, { status: ['pending', 'cancelled'] });
  }

  list(q: z.output<typeof ordersQuery>) {
    const day = sql`(${orders.placedAt} at time zone 'Africa/Kigali')::date`;
    const customer = sql`(select c.name from ecommerce.customers c where c.id = ${orders.customerId})`;
    const lineSum = (expr: string) => sql`coalesce((select sum(${sql.raw(expr)}) from ecommerce.order_lines l where l.order_id = ${orders.id}), 0)`;
    const payKey = sql`case when ${orders.paymentStatus} = 'paid' then 'paid' when ${orders.paymentMethod} = 'cod' then 'cod' else 'unpaid' end`;
    return this.tx.withTx(async (tx) => {
      const today = this.clock.today();
      // Everything but the status tab, so each tab can show its count.
      const base = and(
        ne(orders.status, 'draft'),
        q.paymentStatus ? eq(orders.paymentStatus, q.paymentStatus) : undefined,
        q.payment?.length ? inArray(payKey, q.payment) : undefined,
        q.area?.length ? inArray(orders.deliveryArea, q.area) : undefined,
        q.rider?.length ? inArray(orders.riderName, q.rider) : undefined,
        q.channel ? eq(orders.channel, q.channel) : undefined,
        q.riderName ? eq(orders.riderName, q.riderName) : undefined,
        q.from ? sql`${day} >= ${q.from}::date` : undefined,
        q.to ? sql`${day} <= ${q.to}::date` : undefined,
        q.q ? or(ilike(orders.ref, like(q.q)), ilike(orders.deliveryArea, like(q.q)), sql`${customer} ilike ${like(q.q)}`) : undefined,
      );
      const where = and(
        base,
        q.status === 'cancelled' ? inArray(orders.status, ['cancelled', 'returned']) : q.status ? eq(orders.status, q.status) : undefined,
        q.board === 'true' ? or(inArray(orders.status, LIVE), and(eq(orders.status, 'delivered'), sql`(${orders.deliveredAt} at time zone 'Africa/Kigali')::date = ${today}::date`)) : undefined,
      );
      const k = keyset(
        q,
        {
          ref: orders.ref,
          customer: sql`coalesce(${customer}, '')`,
          items: lineSum('l.qty'),
          total: sql`${lineSum('l.unit_price * l.qty - l.discount')} - ${orders.discount} + ${orders.deliveryFee}`,
          placedAt: orders.placedAt,
        },
        '-ref',
        orders.id,
      );
      const rows = await tx.select({ row: orders, id: orders.id, key: k.key }).from(orders).where(and(where, k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const paged = k.page(rows, q.limit);
      const page = { nextCursor: paged.nextCursor, items: paged.items.map((r) => r.row) };
      const n = sql<number>`count(*)`.mapWith(Number);
      const tabs = await tx.select({ status: orders.status, n }).from(orders).where(base).groupBy(orders.status);
      const every = await tx.select({ status: orders.status, area: orders.deliveryArea, delayed: sql<boolean>`${orders.delayNote} is not null or ${orders.wasEta} is not null`, n }).from(orders).where(ne(orders.status, 'draft')).groupBy(orders.status, orders.deliveryArea, sql`3`);
      const [{ total }] = await tx.select({ total: n }).from(orders).where(where);
      const sum = (list: { n: number }[]) => list.reduce((s, x) => s + x.n, 0);
      return {
        ...page,
        items: await this.repo.views(tx, page.items),
        total,
        counts: { all: sum(tabs), ...Object.fromEntries(tabs.map((t) => [t.status, t.n])) },
        areas: [...new Set(every.map((e) => e.area).filter(Boolean))].sort(),
        summary: {
          all: sum(every),
          pending: sum(every.filter((e) => e.status === 'pending')),
          dispatched: sum(every.filter((e) => e.status === 'dispatched')),
          delayed: sum(every.filter((e) => e.status === 'dispatched' && e.delayed)),
        },
      };
    });
  }

  get(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const o = found((await tx.select().from(orders).where(eq(orders.ref, ref)))[0], `Order ${ref}`);
      const lines = await this.repo.lines(tx, [o.id]);
      const [transaction] = o.transactionId ? await tx.select().from(transactions).where(eq(transactions.id, o.transactionId)) : [];
      const [invoice] = o.invoiceId ? await tx.select().from(invoices).where(eq(invoices.id, o.invoiceId)) : [];
      const cost = seesCost(user);
      return {
        ...(await this.one(tx, o)),
        stats: o.customerId ? await this.parties.statsFor(tx, o.customerId) : undefined,
        transaction: transaction && view(transaction),
        invoice: invoice && view(invoice),
        ...(cost && { cogs: lines.reduce((s, l) => s + l.cost * BigInt(l.line.qty), 0n) }),
        seesCost: cost,
      };
    });
  }

  /** Active products with free stock per variant, for the order form. */
  sellable(user: SessionUser) {
    return this.tx.withTx(async (tx) => {
      // shortcut: the whole active catalogue in one response; add search/paging past a few thousand variants.
      const rows = await tx
        .select({ variant: variants, product: { id: products.id, name: products.name, sku: products.sku, category: products.category, price: products.price, image: products.image, lowStockAt: products.lowStockAt, cost: products.cost } })
        .from(variants)
        .innerJoin(products, eq(products.id, variants.productId))
        .where(eq(products.status, 'active'));
      const free = await this.stock.available(tx, rows.map((r) => r.variant.id));
      const cost = seesCost(user);
      return { items: rows.map((r) => ({ variant: view(r.variant), product: { ...r.product, cost: cost ? r.product.cost : undefined }, available: free.get(r.variant.id) ?? 0 })), seesCost: cost };
    });
  }

  createDraft(user: SessionUser) {
    allow(user, 'create');
    return this.tx.withTx(async (tx) => {
      const t = tenant();
      const ref = await this.numbering.next(tx, t.companyId, 'order');
      const [o] = await tx
        .insert(orders)
        .values({ ...t, ref, deliveryFee: 2_000n, smsConfirm: true })
        .returning();
      await this.record(o, `Started order ${ref}`, undefined, 'create');
      return view(o);
    });
  }

  private assertDraft(o: Order) {
    if (o.status !== 'draft') throw new AppError('conflict', `${o.ref} was already placed. Open it from the orders list.`);
  }

  /** Autosave. Unit prices always come from the catalogue, never from the client. */
  saveDraft(user: SessionUser, ref: string, patch: z.output<typeof draftBody>, ifMatch?: number) {
    allow(user, 'create');
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      this.assertDraft(o);
      assertVersion(o, ifMatch);
      const { lines, ...fields } = patch;
      if (fields.customerId) found((await tx.select({ id: customers.id }).from(customers).where(eq(customers.id, fields.customerId)))[0], 'Customer');
      if (lines) {
        await tx.delete(orderLines).where(eq(orderLines.orderId, o.id));
        if (lines.length) {
          const info = await this.stock.lockVariants(tx, lines.map((l) => l.variantId));
          const t = tenant();
          await tx.insert(orderLines).values(
            lines.map((l) => {
              const { variant, product } = info.get(l.variantId)!;
              if (product.status !== 'active') throw new AppError('conflict', `${product.name} is archived.`);
              return { ...t, orderId: o.id, variantId: l.variantId, qty: l.qty, unitPrice: variant.price ?? product.price, discount: l.discount ?? 0n };
            }),
          );
        }
      }
      const next = await this.save(tx, o, fields);
      await this.record(next, `Saved draft ${o.ref}`);
      return this.one(tx, next);
    });
  }

  getDraft(user: SessionUser, ref: string) {
    return this.get(user, ref);
  }

  discardDraft(user: SessionUser, ref: string) {
    allow(user, 'create');
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      if (o.status !== 'draft') throw new AppError('conflict', 'Only drafts can be discarded. Cancel the order instead.');
      await tx.delete(orders).where(eq(orders.id, o.id));
      await this.record(o, `Discarded draft ${o.ref}`);
    });
  }

  /**
   * Pay now and COD / invoice confirm the order; "pending" waits for payment. Reserved orders take
   * stock now. A staff discount above the limit keeps the order pending for the store manager.
   */
  async place(user: SessionUser, ref: string, input: z.output<typeof placeBody>) {
    allow(user, 'create');
    const { mode, payment } = input;
    if (mode === 'pay-now' && !payment) throw new AppError('invalid', 'Collect the payment first, or choose cash on delivery.');
    const paying = mode === 'pay-now' ? payment! : undefined;
    if (paying && WALLETS.includes(paying.method) && !paying.reference) throw new AppError('invalid', 'Enter the MoMo transaction ID.');
    const placed = await this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      this.assertDraft(o);
      const money = await this.repo.plainLines(tx, o);
      if (!o.customerId) throw new AppError('invalid', 'Choose a customer or Walk-in customer.');
      if (!money.lines.length) throw new AppError('invalid', 'Add at least one item.');
      if (!o.pickup && !o.deliveryArea) throw new AppError('invalid', 'Choose a delivery zone.');
      if (!o.pickup && !o.address?.trim()) throw new AppError('invalid', 'Enter the delivery address.');
      for (const l of money.lines) {
        const gross = l.unitPrice * BigInt(l.qty);
        if (l.discount > gross) throw new AppError('invalid', "Discount can't exceed the line total.");
        if (discountTooBig(l.discount, gross) && !o.discountReason?.trim()) throw new AppError('invalid', 'Discounts over 10% need a reason.');
      }
      if (o.discount > money.lines.reduce((s, l) => s + lineTotal(l), 0n)) throw new AppError('invalid', "Discount can't exceed the order.");
      if (o.pickup) money.deliveryFee = 0n;
      const big = hasBigDiscount(money);
      if (big && !o.discountReason?.trim()) throw new AppError('invalid', 'Discounts over 10% need a reason.');
      const needsManager = big && user.role === 'department-staff';
      const total = totalOf(money);
      if (total <= 0n) throw new AppError('invalid', 'The order total must be more than 0.');

      const reserve = o.reserved || mode !== 'pending';
      const confirmed = mode !== 'pending' && !needsManager;
      const now = this.clock.now();
      if (reserve) await this.stock.move(tx, this.saleMoves(o, money.lines, -1, 'sale'));
      const set: Partial<Order> = {
        status: confirmed ? 'confirmed' : 'pending',
        placedAt: now,
        reserved: reserve,
        ...(o.pickup && { deliveryFee: 0n, deliveryArea: 'Pickup – Main store', channel: 'walk-in' as const }),
        ...(confirmed && { confirmedAt: now }),
        paymentMethod: mode === 'cod' ? 'cod' : mode === 'invoice' ? 'invoice' : (paying?.method ?? o.paymentMethod),
      };
      const customer = (await this.customerOf(tx, o))!;
      let invoiceRef: string | undefined;
      if (paying) {
        set.paymentStatus = 'paid';
        set.paidAt = now;
        set.paymentRef = paying.reference;
        set.payerPhone = paying.payerPhone;
        set.transactionId = await this.finance.sale(tx, {
          method: paying.method,
          accountId: paying.accountId,
          amount: total,
          memo: `Order ${o.ref}`,
          source: { type: 'order', id: o.id, ref: o.ref },
          counterparty: customer.name,
          reference: paying.reference,
        });
      } else if (mode === 'invoice') {
        const invoice = await this.finance.invoiceOrder(
          tx,
          o,
          {
            name: customer.name,
            ...(customer.tin && { tin: customer.tin }),
            ...(customer.email && { email: customer.email }),
            ...(customer.phone && { phone: customer.phone }),
            address: customer.address,
          },
          total,
        );
        set.invoiceId = invoice.id;
        invoiceRef = invoice.ref;
      }
      const next = await this.save(tx, o, set);
      if (needsManager) {
        const managers = await tx
          .select({ id: users.id })
          .from(users)
          .where(and(eq(users.role, 'department-manager'), eq(users.departmentId, DEPT), eq(users.status, 'active')));
        await this.notify.notify(tx, {
          userIds: managers.map((m) => m.id),
          type: 'approval',
          module: DEPT,
          title: `Discount on ${o.ref} needs your OK`,
          body: `More than 10% off (${o.discountReason}). Confirm the order to approve it.`,
          href: `/ecommerce/orders?order=${o.ref}`,
        });
      }
      if (o.smsConfirm) await this.sms(tx, customer.phone, `PEC order ${o.ref} received: ${fmt(total)} RWF.`);
      await this.search.index(tx, { entityType: 'order', entityId: o.id, title: `${o.ref} · ${customer.name}`, href: `/ecommerce/orders?order=${o.ref}`, module: 'ecommerce', departmentId: DEPT });
      await this.record(next, `Order ${o.ref} ${confirmed ? 'confirmed' : 'saved as pending'} · ${fmt(total)} RWF${invoiceRef ? ` · invoiced on ${invoiceRef}` : ''}`, undefined, 'create');
      return { order: view(next), total, discountApproval: needsManager, invoiceRef };
    });
    if (placed.invoiceRef) await this.finance.issueInvoice(placed.invoiceRef);
    return placed;
  }

  private snapshot(o: Order, movedStock: boolean): Undo {
    return { at: this.clock.now().toISOString(), movedStock, paymentStatus: o.paymentStatus, prev: Object.fromEntries(UNDOABLE.map((k) => [k, o[k]])) };
  }

  /** Pending → Confirmed → Packed → Dispatched → Delivered. Cancelling has its own command. */
  setStatus(user: SessionUser, ref: string, status: Order['status'], ifMatch?: number) {
    allow(user);
    if (status === 'cancelled') throw new AppError('invalid', 'Use Cancel order so the stock and payment are handled.');
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      assertVersion(o, ifMatch);
      const block = moveBlocker(o, status);
      if (block) throw new AppError('conflict', block);
      if (o.status === status) return { order: view(o), movedStock: false };
      const money = await this.repo.plainLines(tx, o);
      if (o.status === 'pending' && user.role === 'department-staff' && hasBigDiscount(money))
        throw new AppError('forbidden', 'The discount needs the store manager to confirm this order.');
      const needsStock = !o.reserved && o.status === 'pending';
      if (needsStock) await this.stock.move(tx, this.saleMoves(o, money.lines, -1, 'sale'));
      const now = this.clock.now();
      const passed = PIPELINE.slice(PIPELINE.indexOf(o.status) + 1, PIPELINE.indexOf(status) + 1);
      const stamps = Object.fromEntries(passed.map((s) => [STAMPED[PIPELINE.indexOf(s) - 1], now]));
      const next = await this.save(tx, o, {
        ...stamps,
        status,
        ...(needsStock && { reserved: true }),
        ...(status === 'delivered' && { eta: null }),
        undo: this.snapshot(o, needsStock),
      });
      await this.record(next, `Order ${o.ref} ${status}`, { status: [o.status, status] });
      return { order: view(next), movedStock: needsStock };
    });
  }

  /** Reverses the last status, rider or delay change within the undo window. */
  undo(user: SessionUser, ref: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      const undo = o.undo as Undo | null;
      if (!undo || o.status === 'cancelled' || o.status === 'returned' || this.clock.now().getTime() - Date.parse(undo.at) > UNDO_MINUTES * 60_000)
        throw new AppError('conflict', "This can't be undone any more.");
      if (o.paymentStatus !== undo.paymentStatus) throw new AppError('conflict', "Payment changed since. Undo isn't possible.");
      if (undo.movedStock) {
        const { lines } = await this.repo.plainLines(tx, o);
        await this.stock.move(tx, this.saleMoves(o, lines, 1, 'cancel'));
      }
      const prev = Object.fromEntries(
        Object.entries(undo.prev).map(([k, v]) => [k, v !== null && (STAMPED as readonly string[]).includes(k) ? new Date(v as string) : v]),
      ) as Partial<Order>;
      const next = await this.save(tx, o, { ...prev, undo: null });
      await this.record(next, `Undid change on ${o.ref}`, { status: [o.status, next.status] });
      return view(next);
    });
  }

  /** COD collection, MoMo link paid or bank transfer for an unpaid order. */
  collectPayment(user: SessionUser, ref: string, input: z.output<typeof paymentBody>) {
    allow(user);
    if (WALLETS.includes(input.method) && !input.reference) throw new AppError('invalid', 'Enter the MoMo transaction ID.');
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      if (o.status === 'draft' || o.status === 'cancelled') throw new AppError('conflict', `A ${o.status} order can't take a payment.`);
      if (o.paymentStatus !== 'unpaid') throw new AppError('conflict', 'This order is already paid.');
      const total = totalOf(await this.repo.plainLines(tx, o));
      const stored = storedTotal(await storedValueOf(tx, o.ref));
      const due = total - stored;
      if (input.amount !== due) throw new AppError('invalid', `Amount must equal ${fmt(due)} RWF. Partial payments aren't supported yet.`);
      if (stored) await this.finance.storedSale(tx, stored, `Points and cards on ${o.ref}`, { type: 'order', id: o.id, ref: o.ref });
      const cash = {
        method: input.method,
        accountId: input.accountId,
        amount: due,
        memo: `Order ${o.ref}`,
        source: { type: 'order', id: o.id, ref: o.ref },
        counterparty: (await this.customerOf(tx, o))?.name ?? 'Walk-in customer',
        reference: input.reference || 'CASH',
      };
      const transactionId = o.invoiceId ? await this.finance.payInvoice(tx, o.invoiceId, cash) : await this.finance.sale(tx, cash);
      const next = await this.save(tx, o, {
        paymentStatus: 'paid',
        paidAt: this.clock.now(),
        paymentRef: input.reference,
        payerPhone: input.payerPhone,
        transactionId,
        undo: null,
        ...(o.paymentMethod !== 'cod' && o.paymentMethod !== 'invoice' && { paymentMethod: input.method }),
      });
      await this.record(next, `Payment of ${fmt(total)} RWF recorded for ${o.ref}`, { paymentStatus: ['unpaid', 'paid'] });
      return { order: view(next), amount: total };
    });
  }

  assignRider(user: SessionUser, ref: string, { riderName, eta }: z.output<typeof riderBody>, ifMatch?: number) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      assertVersion(o, ifMatch);
      const next = await this.save(tx, o, { riderName, ...(eta && { eta, wasEta: null, delayNote: null }), undo: this.snapshot(o, false) });
      await this.record(next, `Rider ${riderName} assigned to ${o.ref}`);
      return view(next);
    });
  }

  reportDelay(user: SessionUser, ref: string, minutes: number, note: string, ifMatch?: number) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      assertVersion(o, ifMatch);
      if (o.status !== 'dispatched') throw new AppError('conflict', 'Only orders out for delivery can be late.');
      const base = o.eta ?? '12:00';
      const next = await this.save(tx, o, { eta: addMinutes(base, minutes), wasEta: o.wasEta ?? base, delayNote: note || null, undo: this.snapshot(o, false) });
      await this.record(next, `Delay of ${minutes} min reported on ${o.ref}`);
      return view(next);
    });
  }

  setNote(user: SessionUser, ref: string, note: string, ifMatch?: number) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      assertVersion(o, ifMatch);
      const next = await this.save(tx, o, { note: note || null });
      await this.record(next, `Note updated on ${o.ref}`);
      return view(next);
    });
  }

  /** Releases stock, voids an open invoice, refunds what was paid (up to the approval threshold). */
  cancel(user: SessionUser, ref: string, reason: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      if (o.status === 'cancelled') throw new AppError('conflict', 'This order is already cancelled.');
      const block = moveBlocker(o, 'cancelled');
      if (block) throw new AppError('conflict', block);
      const money = await this.repo.plainLines(tx, o);
      const total = totalOf(money);
      const paid = o.paymentStatus === 'paid';
      if (paid && total > BigInt(REFUND_THRESHOLD))
        throw new AppError('conflict', `Refunds above ${fmt(BigInt(REFUND_THRESHOLD))} RWF need Finance approval. Log a return for this order instead.`);
      const released = o.reserved ? money.lines.reduce((s, l) => s + l.qty, 0) : 0;
      if (o.reserved) await this.stock.move(tx, this.saleMoves(o, money.lines, 1, 'cancel'));
      if (o.invoiceId && !paid) await this.finance.voidInvoice(tx, o.invoiceId, `Order ${o.ref} cancelled: ${reason}`);
      // Points and cards go back where they came from; only money that came in goes out.
      const stored = await returnStoredValue(tx, o.ref);
      const cash = total - stored;
      if (paid && stored) await this.finance.storedRefund(tx, stored, `Points and cards back – cancelled ${o.ref}`, { type: 'order', id: o.id, ref: o.ref });
      if (paid && cash > 0n) {
        const method: PaymentMethod = o.paymentMethod === 'cod' ? 'cash' : o.paymentMethod === 'invoice' ? 'bank' : o.paymentMethod;
        await this.finance.refund(tx, {
          method,
          amount: cash,
          memo: `Refund – cancelled ${o.ref}`,
          source: { type: 'order', id: o.id, ref: o.ref },
          counterparty: (await this.customerOf(tx, o))?.name ?? 'Walk-in customer',
          reference: o.ref,
        });
        const phone = o.payerPhone && normalizeRwPhone(o.payerPhone);
        if ((method === 'momo' || method === 'airtel') && phone)
          await this.outbox.enqueue(tx, { type: 'shop.payout', payload: { provider: method, phone, amount: cash.toString(), reference: `${o.ref}-refund`, notifyUserId: user.userId } });
      }
      const next = await this.save(tx, o, { status: 'cancelled', note: `Cancelled: ${reason}`, undo: null, ...(paid && { paymentStatus: 'refunded' as const }) });
      await this.record(next, `Cancelled ${o.ref}: ${reason}`, { status: [o.status, 'cancelled'] });
      return { released, refunded: paid ? cash : 0n };
    });
  }

  sendPaymentLink(user: SessionUser, ref: string, phone: string) {
    allow(user);
    const to = normalizeRwPhone(phone);
    if (!to) throw new AppError('invalid', 'Enter a valid MTN or Airtel number (07X XXX XXXX).');
    return this.tx.withTx(async (tx) => {
      const o = await this.locked(tx, ref);
      if (o.paymentStatus !== 'unpaid' || o.status === 'cancelled') throw new AppError('conflict', 'There is nothing to pay on this order.');
      const total = totalOf(await this.repo.plainLines(tx, o));
      // shortcut: no hosted payment page yet; the text carries the amount and order ref.
      const link = `pec://pay/${o.ref}`;
      await this.sms(tx, to, `Pay ${fmt(total)} RWF for PEC order ${o.ref}: ${link}`);
      await this.record(o, `Payment link for ${fmt(total)} RWF sent`);
      return { phone: to, link };
    });
  }

  /** Lines of a delivered order, minus what earlier returns took. */
  async returnableLines(tx: Tx, orderId: string) {
    const lines = await this.repo.lines(tx, [orderId]);
    const earlier = await tx.select({ id: returns.id }).from(returns).where(and(eq(returns.orderId, orderId), ne(returns.status, 'rejected')));
    const taken = earlier.length ? await tx.select().from(returnLines).where(inArray(returnLines.returnId, earlier.map((r) => r.id))) : [];
    return lines.map((l) => ({
      ...l,
      left: l.line.qty - taken.filter((t) => t.orderLineId === l.line.id).reduce((s, t) => s + t.qty, 0),
    }));
  }

  returnable(ref: string) {
    return this.tx.withTx(async (tx) => {
      const o = found((await tx.select().from(orders).where(eq(orders.ref, ref)))[0], `Order ${ref}`);
      const items = await this.returnableLines(tx, o.id);
      return { order: view(o), items: items.map((i) => ({ line: view(i.line), productId: i.productId, productName: i.productName, category: i.category, image: i.image, sku: i.sku, left: i.left })) };
    });
  }
}
