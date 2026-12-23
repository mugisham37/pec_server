import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, eq, ilike, inArray, or, sql, desc } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { customers, orders, products, returnLines, returns, stockAdjustments } from '../database/schema/ecommerce.js';
import { approvals } from '../database/schema/operations.js';
import { kigaliDate } from '../domain/dates.js';
import { REFUND_THRESHOLD } from '../domain/rules.js';
import { ApprovalHandlerRegistry } from '../shared/approvals/handlers.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { SearchService } from '../shared/search/search.service.js';
import { uuidv7 } from '../shared/ids.js';
import { giftCards } from '../database/schema/shop.js';
import { allow, DEPT, found, seesCost, supervise, tenant } from './access.js';
import { storedTotal, storedValueOf } from './stored-value.js';
import { lineShare, LIVE, normalizeRwPhone, RETURN_WINDOW_DAYS, totalOf } from './ecommerce.rules.js';
import type { createReturnBody, inspectBody, returnsQuery } from './ecommerce.schemas.js';
import './ecommerce.events.js';
import { FinanceGateway } from './finance.gateway.js';
import { OrdersRepository } from './orders.repository.js';
import { OrdersService } from './orders.service.js';
import { PartiesService } from './parties.service.js';
import { ProductsService } from './products.service.js';
import { StockRepository, type Move } from './stock.repository.js';
import { view } from './views.js';
import { keyset, like } from '../real-estate/keyset.js';

type Return = typeof returns.$inferSelect;
const fmt = (n: bigint) => n.toLocaleString('en-US');
const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);

@Injectable()
export class ReturnsService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly outbox: OutboxService,
    private readonly search: SearchService,
    private readonly stock: StockRepository,
    private readonly repo: OrdersRepository,
    private readonly ordersService: OrdersService,
    private readonly finance: FinanceGateway,
    private readonly approvalsService: ApprovalsService,
    private readonly handlers: ApprovalHandlerRegistry,
    private readonly productsService: ProductsService,
    private readonly parties: PartiesService,
  ) {}

  onModuleInit() {
    // Ticket refunds share the 'refund' type: ids that aren't shop returns are ignored.
    const decide = async (tx: Tx, returnId: string, approved: boolean, by: string) => {
      const [r] = await tx.select().from(returns).where(eq(returns.id, returnId)).for('update');
      if (r?.status !== 'awaiting-approval') return;
      if (approved) await this.finalize(tx, r, by);
      else await tx.update(returns).set({ status: 'received', version: r.version + 1 }).where(eq(returns.id, r.id));
    };
    this.handlers.register({ type: 'refund', onApproved: (tx, id, by) => decide(tx, id, true, by), onRejected: (tx, id, by) => decide(tx, id, false, by) });
  }

  private async locked(tx: Tx, ref: string): Promise<Return> {
    const [r] = await tx.select().from(returns).where(eq(returns.ref, ref)).for('update');
    return found(r, `Return ${ref}`);
  }

  private record(r: Return, summary: string, action: 'create' | 'update' | 'approve' | 'reject' = 'update') {
    return this.audit.record({ action, entity: 'return', entityId: r.id, entityRef: r.ref, summary });
  }

  private async views(tx: Tx, rows: Return[]) {
    const ids = rows.map((r) => r.id);
    const lines = ids.length ? await tx.select().from(returnLines).where(inArray(returnLines.returnId, ids)) : [];
    const orderIds = [...new Set(rows.map((r) => r.orderId))];
    const sold = orderIds.length ? await tx.select().from(orders).where(inArray(orders.id, orderIds)) : [];
    const items = await this.repo.lines(tx, orderIds);
    const customerIds = sold.flatMap((o) => (o.customerId ? [o.customerId] : []));
    const people = customerIds.length ? await tx.select({ id: customers.id, name: customers.name, slug: customers.slug }).from(customers).where(inArray(customers.id, customerIds)) : [];
    return rows.map((r) => {
      const order = sold.find((o) => o.id === r.orderId)!;
      const mine = lines
        .filter((l) => l.returnId === r.id)
        .map((l) => {
          const item = items.find((i) => i.line.id === l.orderLineId)!;
          return { line: view(l), productId: item.productId, productName: item.productName, category: item.category, image: item.image, sku: item.sku, value: lineShare(item.line, l.qty) };
        });
      const days = order.deliveredAt ? daysBetween(kigaliDate(order.deliveredAt), kigaliDate(r.requestedAt)) : 0;
      return {
        ret: view(r),
        order: view(order),
        customer: people.find((c) => c.id === order.customerId),
        items: mine,
        units: mine.reduce((s, i) => s + i.line.qty, 0),
        value: mine.reduce((s, i) => s + i.value, 0n),
        deliveredDaysAgo: days,
        withinPolicy: days <= RETURN_WINDOW_DAYS,
      };
    });
  }

  /** Counts and refunds for returns requested / refunded in [from, to]. */
  async summary(tx: Tx, from: string, to: string) {
    const day = (col: typeof returns.requestedAt | typeof returns.refundedAt) => sql`(${col} at time zone 'Africa/Kigali')::date`;
    const n = sql<number>`count(*)`.mapWith(Number);
    const requested = await tx.select({ reason: returns.reason, n }).from(returns).where(sql`${day(returns.requestedAt)} between ${from}::date and ${to}::date`).groupBy(returns.reason).orderBy(desc(n));
    const [refunded] = await tx
      .select({ n, amount: sql<string>`coalesce(sum(${returns.refundAmount}), 0)` })
      .from(returns)
      .where(and(eq(returns.status, 'refunded'), sql`${day(returns.refundedAt)} between ${from}::date and ${to}::date`));
    const [{ delivered }] = await tx
      .select({ delivered: n })
      .from(orders)
      .where(sql`(${orders.deliveredAt} at time zone 'Africa/Kigali')::date between ${from}::date and ${to}::date`);
    const count = requested.reduce((sum, r) => sum + r.n, 0);
    return {
      count,
      refunded: BigInt(refunded!.amount),
      refundedCount: refunded!.n,
      rate: delivered ? count / delivered : 0,
      reasons: requested.map((r) => [r.reason, r.n] as const),
    };
  }

  list(q: z.output<typeof returnsQuery>) {
    const order = sql`(select o.ref from ecommerce.orders o where o.id = ${returns.orderId})`;
    const customer = sql`(select c.name from ecommerce.orders o join ecommerce.customers c on c.id = o.customer_id where o.id = ${returns.orderId})`;
    return this.tx.withTx(async (tx) => {
      const needle = q.q ? like(q.q) : undefined;
      // Everything but the status tab, so each tab can show its count.
      const base = needle
        ? or(
            ilike(returns.ref, needle),
            sql`${order} ilike ${needle}`,
            sql`${customer} ilike ${needle}`,
            sql`exists (select 1 from ecommerce.return_lines rl join ecommerce.order_lines l on l.id = rl.order_line_id join ecommerce.variants v on v.id = l.variant_id join ecommerce.products p on p.id = v.product_id where rl.return_id = ${returns.id} and p.name ilike ${needle})`,
          )
        : undefined;
      const where = and(base, q.status === 'review' ? inArray(returns.status, ['received', 'approved']) : q.status ? eq(returns.status, q.status) : undefined);
      const k = keyset(q, { ref: returns.ref, order, customer: sql`coalesce(${customer}, '')`, value: returns.refundAmount, status: sql`${returns.status}::text`, requestedAt: returns.requestedAt }, '-ref', returns.id);
      const rows = await tx.select({ row: returns, id: returns.id, key: k.key }).from(returns).where(and(where, k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const paged = k.page(rows, q.limit);
      const page = { nextCursor: paged.nextCursor, items: paged.items.map((r) => r.row) };
      const n = sql<number>`count(*)`.mapWith(Number);
      const tabs = await tx.select({ status: returns.status, n }).from(returns).where(base).groupBy(returns.status);
      const [{ total }] = await tx.select({ total: n }).from(returns).where(where);
      const [{ waiting }] = await tx.select({ waiting: n }).from(returns).where(inArray(returns.status, ['received', 'approved']));
      const counts: Record<string, number> = Object.fromEntries(tabs.map((t) => [t.status, t.n]));
      counts.all = tabs.reduce((s, t) => s + t.n, 0);
      counts.review = (counts.received ?? 0) + (counts.approved ?? 0);
      const today = this.clock.today();
      return { ...page, items: await this.views(tx, page.items), total, counts, waiting, summary: await this.summary(tx, `${today.slice(0, 7)}-01`, today) };
    });
  }

  get(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const r = found((await tx.select().from(returns).where(eq(returns.ref, ref)))[0], `Return ${ref}`);
      const [v] = await this.views(tx, [r]);
      const steps = await tx.select().from(approvals).where(and(eq(approvals.subjectType, 'refund'), eq(approvals.subjectId, r.id)));
      const cost = seesCost(user);
      const stocked = v.items.length ? await tx.select().from(products).where(inArray(products.id, v.items.map((i) => i.productId))) : [];
      const stock = await this.productsService.withStock(tx, stocked, cost);
      const [c] = v.customer ? await tx.select().from(customers).where(eq(customers.id, v.customer.id)) : [];
      return {
        ...v,
        items: v.items.map((i) => ({ ...i, cost: cost ? stocked.find((p) => p.id === i.productId)?.cost : undefined })),
        customer: c && this.parties.customerView(c),
        stock,
        approvals: steps.map(view),
        seesCost: cost,
      };
    });
  }

  create(user: SessionUser, input: z.output<typeof createReturnBody>) {
    allow(user, 'create');
    return this.tx.withTx(async (tx) => {
      // The order lock stops two requests from returning the same units.
      const [row] = await tx.select().from(orders).where(eq(orders.ref, input.orderRef)).for('update');
      const o = found(row, `Order ${input.orderRef}`);
      if (o.status !== 'delivered' && o.status !== 'returned')
        throw new AppError('conflict', LIVE.includes(o.status) ? 'Only delivered orders can be returned. Cancel open orders instead.' : 'This order was never delivered.');
      if (user.role === 'department-staff' && o.deliveredAt && daysBetween(kigaliDate(o.deliveredAt), this.clock.today()) > RETURN_WINDOW_DAYS)
        throw new AppError('forbidden', `The ${RETURN_WINDOW_DAYS}-day return window has passed. Ask the store manager.`);
      const chosen = input.lines.filter((l) => l.qty > 0);
      if (!chosen.length) throw new AppError('invalid', 'Choose at least one item to return.');
      if (new Set(chosen.map((l) => l.orderLineId)).size !== chosen.length) throw new AppError('invalid', 'Each item can only be listed once.');
      const lines = await this.ordersService.returnableLines(tx, o.id);
      const value = chosen.reduce((s, l) => {
        const item = found(lines.find((x) => x.line.id === l.orderLineId), 'Order line');
        if (l.qty > item.left) throw new AppError('invalid', `You can return at most ${item.left}.`);
        return s + lineShare(item.line, l.qty);
      }, 0n);
      const t = tenant();
      const ref = await this.numbering.next(tx, t.companyId, 'return');
      const [r] = await tx
        .insert(returns)
        .values({
          ...t,
          ref,
          orderId: o.id,
          reason: input.reason,
          refundAmount: value,
          restock: input.reason === 'changed-mind' || input.reason === 'wrong-item',
          requestedAt: this.clock.now(),
          note: input.note || null,
        })
        .returning();
      await tx.insert(returnLines).values(chosen.map((l) => ({ ...t, returnId: r.id, orderLineId: l.orderLineId, qty: l.qty })));
      await this.search.index(tx, { entityType: 'return', entityId: r.id, title: `${ref} · ${o.ref}`, href: `/ecommerce/returns/${ref}`, module: 'ecommerce', departmentId: DEPT });
      await this.record(r, `Return requested for ${o.ref}`, 'create');
      return view(r);
    });
  }

  approve(user: SessionUser, ref: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const r = await this.locked(tx, ref);
      if (r.status !== 'requested') throw new AppError('conflict', "This return isn't waiting for approval.");
      const [next] = await tx.update(returns).set({ status: 'approved', approvedAt: this.clock.now(), version: r.version + 1 }).where(eq(returns.id, r.id)).returning();
      await this.record(r, `Approved return ${r.ref}`, 'approve');
      return view(next);
    });
  }

  receive(user: SessionUser, ref: string, receivedBy: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const r = await this.locked(tx, ref);
      if (r.status !== 'approved' && r.status !== 'requested') throw new AppError('conflict', 'This return was already received.');
      const now = this.clock.now();
      const [next] = await tx
        .update(returns)
        .set({ status: 'received', receivedAt: now, receivedBy: receivedBy || null, ...(r.status === 'requested' && { approvedAt: now }), version: r.version + 1 })
        .where(eq(returns.id, r.id))
        .returning();
      await this.record(r, `Received the items for ${r.ref}`);
      return view(next);
    });
  }

  /** Inspect and refund. Refunds above the threshold wait for approval; nothing moves until then. */
  complete(user: SessionUser, ref: string, input: z.output<typeof inspectBody>) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const r = await this.locked(tx, ref);
      if (r.status !== 'received' && r.status !== 'approved')
        throw new AppError('conflict', r.status === 'requested' ? 'Receive the items before inspecting them.' : `This return is already ${r.status}.`);
      const [o] = await tx.select().from(orders).where(eq(orders.id, r.orderId)).for('update');
      const lines = await tx.select().from(returnLines).where(eq(returnLines.returnId, r.id));
      if (input.lines.length !== lines.length || lines.some((l) => !input.lines.some((i) => i.orderLineId === l.orderLineId)))
        throw new AppError('invalid', 'Choose a condition for every item.');
      if (input.refundType === 'partial' && !input.reason) throw new AppError('invalid', 'Enter a reason for a partial refund.');
      if (input.refundType !== 'store-credit' && !input.method) throw new AppError('invalid', 'Choose how to refund.');
      if (input.amount > 0n && o.paymentStatus === 'unpaid')
        throw new AppError('conflict', "This order hasn't been paid, so there is nothing to pay back.");
      if ((input.method === 'momo' || input.method === 'airtel') && !normalizeRwPhone(input.to ?? '')) throw new AppError('invalid', 'Enter a valid MoMo number.');
      const money = await this.repo.plainLines(tx, o);
      const [{ done }] = await tx
        .select({ done: sql<string>`coalesce(sum(${returns.refundAmount}), 0)` })
        .from(returns)
        .where(and(eq(returns.orderId, o.id), inArray(returns.status, ['refunded', 'awaiting-approval'])));
      const value = lines.reduce((s, l) => s + lineShare(money.lines.find((x) => x.id === l.orderLineId)!, l.qty), 0n);
      const cap = value + (input.refundDelivery ? o.deliveryFee : 0n);
      const left = totalOf(money) - BigInt(done);
      let max = cap < left ? cap : left;
      if (input.refundType !== 'store-credit') {
        // Money paid back can't exceed money that came in: the part paid in points or cards returns as store credit.
        const [{ cash }] = await tx
          .select({ cash: sql<string>`coalesce(sum(${returns.refundAmount}), 0)` })
          .from(returns)
          .where(and(eq(returns.orderId, o.id), inArray(returns.status, ['refunded', 'awaiting-approval']), sql`${returns.refundType} is distinct from 'store-credit'`));
        const came = totalOf(money) - storedTotal(await storedValueOf(tx, o.ref)) - BigInt(cash);
        if (came < max) max = came > 0n ? came : 0n;
      }
      if (input.amount > max) throw new AppError('invalid', `Refund can't exceed ${fmt(max)} RWF for these items.`);
      for (const l of lines) {
        const i = input.lines.find((x) => x.orderLineId === l.orderLineId)!;
        await tx.update(returnLines).set({ condition: i.condition, action: i.action, refund: i.refund }).where(eq(returnLines.id, l.id));
      }
      const needsApproval = input.amount > BigInt(REFUND_THRESHOLD);
      const [next] = await tx
        .update(returns)
        .set({
          refundAmount: input.amount,
          refundType: input.refundType,
          refundMethod: input.method ?? null,
          refundTo: input.to ?? null,
          refundDelivery: input.refundDelivery,
          ...(needsApproval && { status: 'awaiting-approval' as const }),
          version: r.version + 1,
        })
        .where(eq(returns.id, r.id))
        .returning();
      if (needsApproval) {
        const { route } = await this.approvalsService.submit(tx, {
          subjectType: 'refund',
          subjectId: r.id,
          subjectRef: r.ref,
          title: `Customer refund – ${o.ref}`,
          amount: input.amount,
          departmentId: DEPT,
          requesterId: user.userId,
        });
        if (route.length) {
          await this.record(r, `Refund of ${fmt(input.amount)} RWF sent for approval`);
          return { pending: true, amount: input.amount };
        }
      }
      const result = await this.finalize(tx, next, user.userId, input.accountId);
      return { pending: false, amount: input.amount, ...result };
    });
  }

  /**
   * The return half of an exchange: goods back in, their value becomes store credit that pays the replacement.
   * No money leaves, so it skips the refund approval route; large ones need a supervisor.
   */
  async exchange(user: SessionUser, input: { orderRef: string; lines: { orderLineId: string; qty: number }[]; writeOff: boolean; note: string }) {
    const created = await this.create(user, { orderRef: input.orderRef, lines: input.lines, reason: 'wrong-item', note: input.note });
    return this.tx.withTx(async (tx) => {
      const r = await this.locked(tx, (created as unknown as { ref: string }).ref);
      if (r.refundAmount > BigInt(REFUND_THRESHOLD)) supervise(user);
      const now = this.clock.now();
      await tx.update(returnLines).set({ condition: input.writeOff ? 'damaged' : 'like-new', action: input.writeOff ? 'write-off' : 'restock' }).where(eq(returnLines.returnId, r.id));
      const [next] = await tx
        .update(returns)
        .set({ status: 'received', refundType: 'store-credit', approvedAt: now, receivedAt: now, version: r.version + 1 })
        .where(eq(returns.id, r.id))
        .returning();
      const { card } = await this.finalize(tx, next!, user.userId);
      if (!card) throw new AppError('conflict', 'This order has nothing paid to exchange.');
      return { returnRef: r.ref, card, credit: r.refundAmount };
    });
  }

  /** Stock and money effects of an inspected return (also run when a big refund gets approved). */
  private async finalize(tx: Tx, r: Return, by: string, accountId?: string) {
    const [o] = await tx.select().from(orders).where(eq(orders.id, r.orderId)).for('update');
    const lines = await tx.select().from(returnLines).where(eq(returnLines.returnId, r.id));
    const items = await this.repo.lines(tx, [o.id]);
    const moves: Move[] = [];
    let restocked = 0;
    let writtenOff = 0;
    for (const l of lines) {
      const item = items.find((i) => i.line.id === l.orderLineId)!;
      const variantId = item.line.variantId;
      moves.push({ variantId, qty: l.qty, reason: 'return', source: { type: 'return', id: r.id }, byId: by });
      if (l.action !== 'write-off') {
        restocked += l.qty;
        continue;
      }
      writtenOff += l.qty;
      const t = tenant();
      const ref = await this.numbering.next(tx, t.companyId, 'stock-adjustment');
      const note = `Written off from ${r.ref}`;
      const [adj] = await tx
        .insert(stockAdjustments)
        .values({ ...t, ref, variantId, mode: 'remove', delta: -l.qty, reason: 'damaged', note, cost: item.cost * BigInt(l.qty), status: 'posted' })
        .returning({ id: stockAdjustments.id });
      moves.push({ variantId, qty: -l.qty, reason: 'write-off', source: { type: 'adjustment', id: adj.id }, note, byId: by });
    }
    await this.stock.move(tx, moves);

    if (r.refundType !== 'store-credit' && r.refundAmount > 0n) {
      const method = r.refundMethod ?? 'cash';
      const [c] = o.customerId ? await tx.select({ name: customers.name }).from(customers).where(eq(customers.id, o.customerId)) : [];
      await this.finance.refund(tx, {
        method,
        accountId,
        amount: r.refundAmount,
        memo: `Refund ${r.ref} for ${o.ref}`,
        source: { type: 'return', id: r.id, ref: r.ref },
        counterparty: c?.name ?? 'Walk-in customer',
        reference: r.ref,
      });
      const phone = r.refundTo && normalizeRwPhone(r.refundTo);
      // Sent after commit; the return ref is the provider's dedupe key.
      if ((method === 'momo' || method === 'airtel') && phone)
        await this.outbox.enqueue(tx, { type: 'shop.payout', payload: { provider: method, phone, amount: r.refundAmount.toString(), reference: r.ref, notifyUserId: by } });
    }
    let card: typeof giftCards.$inferSelect | undefined;
    if (r.refundType === 'store-credit' && r.refundAmount > 0n) {
      const [c] = o.customerId ? await tx.select({ partyId: customers.partyId }).from(customers).where(eq(customers.id, o.customerId)) : [];
      const code = `SC-${uuidv7().replaceAll('-', '').slice(-12).toUpperCase()}`;
      [card] = await tx.insert(giftCards).values({ ...tenant(), code, kind: 'credit', initial: r.refundAmount, balance: r.refundAmount, partyId: c?.partyId }).returning();
      await this.finance.storedRefund(tx, r.refundAmount, `Store credit ${code} for ${r.ref}`, { type: 'return', id: r.id, ref: r.ref });
    }
    await tx
      .update(returns)
      .set({ status: 'refunded', refundedAt: this.clock.now(), restock: restocked > 0, version: sql`${returns.version} + 1` })
      .where(eq(returns.id, r.id));

    const all = await tx.select().from(returns).where(and(eq(returns.orderId, o.id), eq(returns.status, 'refunded')));
    const back = await tx.select().from(returnLines).where(inArray(returnLines.returnId, all.map((x) => x.id)));
    const allBack = items.every((i) => back.filter((b) => b.orderLineId === i.line.id).reduce((s, b) => s + b.qty, 0) >= i.line.qty);
    const total = totalOf(await this.repo.plainLines(tx, o));
    const refunded = all.reduce((s, x) => s + x.refundAmount, 0n);
    await tx
      .update(orders)
      .set({
        ...(allBack && { status: 'returned' as const }),
        ...(o.paymentStatus !== 'unpaid' && { paymentStatus: refunded >= total ? ('refunded' as const) : ('partially-refunded' as const) }),
        undo: null,
        version: o.version + 1,
      })
      .where(eq(orders.id, o.id));
    await this.record(r, `Refunded ${fmt(r.refundAmount)} RWF on ${r.ref} · restocked ${restocked}, wrote off ${writtenOff}`);
    return { restocked, writtenOff, card };
  }

  reject(user: SessionUser, ref: string, reason: string) {
    allow(user);
    return this.tx.withTx(async (tx) => {
      const r = await this.locked(tx, ref);
      if (r.status === 'refunded' || r.status === 'rejected') throw new AppError('conflict', `This return is already ${r.status}.`);
      await this.approvalsService.cancel(tx, 'refund', r.id);
      const [next] = await tx.update(returns).set({ status: 'rejected', rejectReason: reason, version: r.version + 1 }).where(eq(returns.id, r.id)).returning();
      await this.record(r, `Rejected return ${r.ref}: ${reason}`, 'reject');
      return view(next);
    });
  }
}
