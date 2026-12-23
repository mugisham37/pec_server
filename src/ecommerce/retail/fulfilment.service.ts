import { randomInt } from 'node:crypto';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CalendarSources } from '../../calendar/calendar.sources.js';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { decrypt } from '../../shared/auth/secrets.js';
import { and, asc, desc, eq, gte, inArray, isNull, lt, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { checkoutOrders } from '../../database/schema/commerce.js';
import { customers, orderLines, orders } from '../../database/schema/ecommerce.js';
import { users } from '../../database/schema/identity.js';
import { codHandovers, deliveries, deliveryZones, shopSettings } from '../../database/schema/shop.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { StorageService } from '../../shared/storage/storage.service.js';
import { allow, DEPT, found, tenant } from '../access.js';
import { totalOf } from '../ecommerce.rules.js';
import { FinanceGateway } from '../finance.gateway.js';
import { OrdersRepository } from '../orders.repository.js';
import { OrdersService } from '../orders.service.js';
import { HttpCourier, SimulatorCourier, type Courier } from './courier.js';
import { parse, type Body, type Section } from './kit.js';
import { paged } from './page.js';
import { RetailSupport } from './support.js';

type Order = typeof orders.$inferSelect;
export const proofBody = z.object({
  code: z.string().regex(/^\d{6}$/, 'Enter the 6-digit code.'),
  photoKey: z.string().max(200).optional(),
  signature: z.string().max(200_000).startsWith('data:image/').optional(),
  lat: z.number().min(-90).max(90).optional(),
  lng: z.number().min(-180).max(180).optional(),
  receivedBy: z.string().max(120).optional(),
  cash: z.string().regex(/^\d{1,15}$/).optional(),
});

/** Pick → pack → ship, riders, proof of delivery, COD, pickup and tracking (plan §6.3). */
@Injectable()
export class FulfilmentService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly orderService: OrdersService,
    private readonly repo: OrdersRepository,
    private readonly finance: FinanceGateway,
    private readonly ledger: LedgerService,
    private readonly storage: StorageService,
    private readonly support: RetailSupport,
    private readonly config: ConfigService<Env, true>,
    private readonly calendar: CalendarSources,
  ) {}

  /** Orders carry a slot, not a date: a delivery sits on the day its rider was assigned. */
  onModuleInit() {
    this.calendar.register({
      key: 'deliveries',
      items: async (user, from, to) => {
        // The calendar asks every source: no shop access just means no deliveries.
        try {
          allow(user, 'view');
        } catch {
          return [];
        }
        return this.tx.withTx(async (tx) => {
          const rows = await tx
            .select({ id: deliveries.id, ref: deliveries.orderRef, at: deliveries.createdAt, slot: orders.slot, rider: orders.riderName })
            .from(deliveries)
            .innerJoin(orders, eq(orders.id, deliveries.orderId))
            .where(and(ne(deliveries.status, 'delivered'), gte(deliveries.createdAt, from), lt(deliveries.createdAt, to)))
            .limit(500);
          return rows.map((d) => ({ id: d.id, type: 'delivery' as const, title: [`Delivery ${d.ref}`, d.slot, d.rider].filter(Boolean).join(' · '), start: d.at, href: '/ecommerce/m/fulfilment' }));
        });
      },
    });
  }

  private async courier(): Promise<Courier> {
    const [s] = await this.tx.withTx((tx) => tx.select().from(shopSettings));
    return s?.courierUrl && s.courierKey ? new HttpCourier(s.courierUrl, decrypt(this.config.get('PII_KEY', { infer: true }), s.courierKey)) : new SimulatorCourier();
  }

  private async load(ref: string) {
    return this.tx.withTx(async (tx) => {
      const order = await this.support.order(tx, ref);
      const [customer] = order.customerId ? await tx.select().from(customers).where(eq(customers.id, order.customerId)) : [];
      const [delivery] = await tx.select().from(deliveries).where(eq(deliveries.orderId, order.id));
      return { order, customer, delivery, total: totalOf(await this.repo.plainLines(tx, order)) };
    });
  }

  /** The delivery (or collection) record of an order, created on first use with its handover code. */
  private async ensure(tx: Tx, order: Order) {
    await tx
      .insert(deliveries)
      .values({ ...tenant(), orderId: order.id, orderRef: order.ref, code: String(randomInt(100_000, 1_000_000)) })
      .onConflictDoNothing();
    return (await tx.select().from(deliveries).where(eq(deliveries.orderId, order.id)).for('update'))[0]!;
  }

  private async pack(user: SessionUser, ref: string) {
    await this.orderService.setStatus(user, ref, 'processing');
    const { order, customer } = await this.load(ref);
    const delivery = await this.tx.withTx((tx) => this.ensure(tx, order));
    if (order.pickup) await this.support.tell(customer, 'order.ready', { ref }, `PEC order ${ref} is ready to collect. Show code ${delivery.code}.`);
    else await this.support.tell(customer, 'order.packed', { ref });
  }

  private async assign(user: SessionUser, ref: string, body: Body) {
    const { riderId } = parse(z.object({ riderId: z.uuid() }), body);
    const rider = await this.tx.withTx(async (tx) => found((await tx.select().from(users).where(and(eq(users.id, riderId), eq(users.status, 'active'))))[0], 'Rider'));
    await this.orderService.assignRider(user, ref, { riderName: rider.name });
    await this.tx.withTx(async (tx) => {
      const d = await this.ensure(tx, await this.support.order(tx, ref));
      const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(deliveries).where(and(eq(deliveries.riderId, riderId), inArray(deliveries.status, ['assigned', 'out'])));
      await tx.update(deliveries).set({ riderId, sequence: n + 1, status: 'assigned' }).where(eq(deliveries.id, d.id));
    });
  }

  private async dispatch(user: SessionUser, ref: string) {
    await this.orderService.setStatus(user, ref, 'dispatched');
    const { order, customer } = await this.load(ref);
    const delivery = await this.tx.withTx(async (tx) => {
      const d = await this.ensure(tx, order);
      await tx.update(deliveries).set({ status: 'out' }).where(eq(deliveries.id, d.id));
      return d;
    });
    await this.support.tell(customer, 'order.out-for-delivery', { ref }, `PEC order ${ref} is on the way. Give the rider code ${delivery.code} when you receive it.`);
  }

  private async bookCourier(user: SessionUser, ref: string) {
    const { order, customer, total } = await this.load(ref);
    const courier = await this.courier();
    // Outside any transaction: it calls the courier.
    const { courierRef } = await courier.book({ orderRef: ref, address: order.address ?? order.deliveryArea, phone: this.support.phoneOf(customer) ?? '', cod: order.paymentMethod === 'cod' && order.paymentStatus !== 'paid' ? total : 0n });
    await this.orderService.assignRider(user, ref, { riderName: courier.name });
    await this.tx.withTx(async (tx) => tx.update(deliveries).set({ courierRef }).where(eq(deliveries.id, (await this.ensure(tx, order)).id)));
  }

  /** Marks the order delivered (stock already left at confirmation) and earns the points. */
  private async finish(user: SessionUser, ref: string) {
    await this.orderService.setStatus(user, ref, 'delivered');
    const { customer, total } = await this.load(ref);
    await this.tx.withTx((tx) => this.support.earn(tx, customer?.partyId, ref, total));
    await this.support.tell(customer, 'order.delivered', { ref });
  }

  private async collect(user: SessionUser, ref: string, body: Body) {
    const { code } = parse(z.object({ code: z.string() }), body);
    const { order, delivery } = await this.load(ref);
    if (!order.pickup) throw new AppError('conflict', 'This order is for delivery.');
    if (delivery?.code !== code) throw new AppError('invalid', 'Wrong pickup code.');
    if (order.paymentStatus !== 'paid' && order.paymentMethod !== 'invoice') await this.orderService.collectPayment(user, ref, { method: 'cash', amount: (await this.load(ref)).total, reference: 'CASH' });
    await this.finish(user, ref);
    await this.tx.withTx((tx) => tx.update(deliveries).set({ status: 'delivered', proof: { at: this.clock.now().toISOString() } }).where(eq(deliveries.id, delivery.id)));
  }

  /** S170. Cash on delivery stays with the rider until handover, when the payment is booked. */
  async deliver(user: SessionUser, ref: string, input: z.output<typeof proofBody>) {
    allow(user);
    const { order, customer, delivery, total } = await this.load(ref);
    if (delivery?.riderId !== user.userId) throw new AppError('forbidden', 'This delivery is not on your run.');
    if (delivery.status === 'delivered') return { ok: true };
    if (order.status !== 'dispatched') throw new AppError('conflict', 'This order has not been dispatched.');
    if (delivery.code !== input.code) throw new AppError('invalid', 'Wrong delivery code.');
    const cod = order.paymentStatus !== 'paid' && order.paymentMethod === 'cod';
    if (cod && BigInt(input.cash ?? 0) !== total) throw new AppError('invalid', `Collect exactly ${total} RWF.`);
    // Verified here, outside the transaction: it talks to storage.
    if (input.photoKey) await this.storage.verifyUpload(input.photoKey);
    const { code: _, cash: __, ...proof } = input;
    await this.tx.withTx(async (tx) => {
      await tx.update(deliveries).set({ status: 'delivered', proof: { ...proof, at: this.clock.now().toISOString() }, codCollected: cod ? total : null }).where(eq(deliveries.id, delivery.id));
      await this.support.audit('delivery', delivery, ref, `Delivered ${ref}`);
    });
    if (cod) await this.support.tell(customer, 'order.delivered', { ref });
    else await this.finish(user, ref);
    return { ok: true };
  }

  failDelivery(user: SessionUser, ref: string, body: Body) {
    allow(user);
    const { reason } = parse(z.object({ reason: z.string().trim().min(3).max(200) }), body);
    return this.tx.withTx(async (tx) => {
      const [d] = await tx.update(deliveries).set({ status: 'failed', note: reason }).where(and(eq(deliveries.orderRef, ref), eq(deliveries.riderId, user.userId), ne(deliveries.status, 'delivered'))).returning();
      found(d, 'Delivery');
      await this.support.audit('delivery', d!, ref, `Delivery failed: ${reason}`);
      return { ok: true };
    });
  }

  /** S169: today's run, in order. The handover code is never sent to the rider. */
  run(user: SessionUser) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(deliveries).where(and(eq(deliveries.riderId, user.userId), inArray(deliveries.status, ['assigned', 'out']))).orderBy(asc(deliveries.sequence));
      const items = [];
      for (const d of rows) {
        const order = await this.support.order(tx, d.orderRef);
        const [c] = order.customerId ? await tx.select().from(customers).where(eq(customers.id, order.customerId)) : [];
        items.push({
          id: d.orderRef,
          ref: d.orderRef,
          status: d.status,
          name: c?.name,
          phone: this.support.phoneOf(c),
          address: [order.deliveryArea, order.address].filter(Boolean).join(' · '),
          slot: order.slot,
          cash: order.paymentMethod === 'cod' && order.paymentStatus !== 'paid' ? totalOf(await this.repo.plainLines(tx, order)) : 0n,
        });
      }
      const unremitted = await tx.select({ cash: deliveries.codCollected }).from(deliveries).where(and(eq(deliveries.riderId, user.userId), isNull(deliveries.handoverId)));
      return { items, cashInHand: unremitted.reduce((n, r) => n + (r.cash ?? 0n), 0n) };
    });
  }

  riders() {
    return this.tx.withTx(async (tx) => ({
      items: await tx.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.status, 'active'), eq(users.departmentId, DEPT))),
    }));
  }

  readonly queue: Section = {
    list: (_u, q) =>
      this.tx.withTx(async (tx) => {
        const page = await paged(
          tx,
          sql`select o.ref as id, o.ref, c.name as customer, o.status, case when o.pickup then 'Collection' else o.delivery_area end as area, o.slot,
                o.rider_name as rider, d.courier_ref as "courierRef", o.placed_at as "createdAt", o.pickup, d.rider_id as "riderId"
              from ecommerce.orders o left join commerce.deliveries d on d.order_id = o.id left join ecommerce.customers c on c.id = o.customer_id
              where o.company_id = ${tenant().companyId} and o.status in ('confirmed', 'processing', 'dispatched')`,
          q,
          // Oldest first: that is the picking order.
          { sorts: ['createdAt', 'ref', 'status'], fallback: 'createdAt', search: ['ref', 'customer', 'area', 'rider'], status: true },
        );
        for (const r of page.items)
          r.actions = r.status === 'confirmed' ? ['pack'] : r.pickup ? ['collect'] : r.status === 'processing' ? ['assign', 'courier', ...(r.rider ? ['dispatch'] : [])] : r.riderId ? [] : ['delivered'];
        return page;
      }),
    verbs: {
      pack: (u, ref) => this.pack(u, ref),
      assign: (u, ref, b) => this.assign(u, ref, b),
      courier: (u, ref) => this.bookCourier(u, ref),
      dispatch: (u, ref) => this.dispatch(u, ref),
      collect: (u, ref, b) => this.collect(u, ref, b),
      delivered: (u, ref) => this.finish(u, ref),
    },
  };

  /** Cash on delivery per rider: what they collected and have not yet handed over. */
  readonly cod: Section = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const rows = await tx
          .select({ riderId: deliveries.riderId, rider: users.name, orders: sql<number>`count(*)`.mapWith(Number), expected: sql<string>`sum(${deliveries.codCollected})` })
          .from(deliveries)
          .innerJoin(users, eq(users.id, deliveries.riderId))
          .where(and(isNull(deliveries.handoverId), sql`${deliveries.codCollected} > 0`))
          .groupBy(deliveries.riderId, users.name);
        return rows.map((r) => ({ id: r.riderId!, ...r }));
      }),
    verbs: { handover: (u, riderId, b) => this.handover(u, riderId, b) },
  };

  private async handover(user: SessionUser, riderId: string, body: Body) {
    allow(user);
    if (user.userId === riderId) throw new AppError('forbidden', 'Someone else must receive your cash.');
    const received = BigInt(parse(z.object({ received: z.string().regex(/^\d{1,15}$/) }), body).received);
    const open = await this.tx.withTx((tx) =>
      tx.select().from(deliveries).where(and(eq(deliveries.riderId, riderId), isNull(deliveries.handoverId), sql`${deliveries.codCollected} > 0`)),
    );
    if (!open.length) throw new AppError('conflict', 'This rider has no cash to hand over.');
    const expected = open.reduce((n, d) => n + d.codCollected!, 0n);
    // Each order books in its own transaction; a retry after a failure skips the ones already paid.
    for (const d of open) {
      const { order, total } = await this.load(d.orderRef);
      if (order.paymentStatus === 'unpaid') await this.orderService.collectPayment(user, d.orderRef, { method: 'cash', amount: total, reference: 'CASH' });
      if (order.status === 'dispatched') await this.finish(user, d.orderRef);
    }
    return this.tx.withTx(async (tx) => {
      const [h] = await tx.insert(codHandovers).values({ ...tenant(), riderId, expected, received }).returning();
      await tx.update(deliveries).set({ handoverId: h!.id }).where(inArray(deliveries.id, open.map((d) => d.id)));
      const gap = received - expected;
      if (gap !== 0n)
        await this.ledger.moveMoney(tx, {
          accountId: await this.finance.cashAccount(tx),
          amount: gap > 0n ? gap : -gap,
          direction: gap > 0n ? 'in' : 'out',
          ledgerCode: LEDGER.cashShort,
          date: this.clock.today(),
          memo: 'Rider cash handover difference',
          source: { type: 'cod-handover', id: h!.id },
          departmentId: DEPT,
          counterparty: 'Rider handover',
          reference: 'COD',
          method: 'cash',
        });
      await this.support.audit('cod-handover', h!, 'cod', `Rider handed over ${received} of ${expected} RWF`, 'create');
      return h;
    });
  }

  readonly zones: Section = {
    list: () => this.tx.withTx(async (tx) => (await tx.select().from(deliveryZones).orderBy(asc(deliveryZones.name))).map((z) => ({ ...z, slotList: z.slots.join(', '), status: z.active ? 'active' : 'off' }))),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(z.object({ name: z.string().trim().min(2).max(80), fee: z.string().regex(/^\d{1,9}$/), slots: z.string().max(300).default('') }), body);
      return this.tx.withTx(async (tx) => {
        const [row] = await tx
          .insert(deliveryZones)
          .values({ ...tenant(), name: input.name, fee: BigInt(input.fee), slots: input.slots.split(',').map((s) => s.trim()).filter(Boolean) })
          .returning();
        await this.support.audit('delivery-zone', row!, row!.name, `Delivery zone ${row!.name}`, 'create');
        return row;
      });
    },
    verbs: {
      toggle: (user, id) => {
        allow(user);
        return this.tx.withTx((tx) => tx.update(deliveryZones).set({ active: sql`not ${deliveryZones.active}` }).where(eq(deliveryZones.id, id)));
      },
    },
  };

  publicZones() {
    return this.tx.withTx(async (tx) => ({
      items: await tx.select({ id: deliveryZones.id, name: deliveryZones.name, fee: deliveryZones.fee, slots: deliveryZones.slots }).from(deliveryZones).where(eq(deliveryZones.active, true)).orderBy(asc(deliveryZones.name)),
    }));
  }

  /** S95: by the secret cart token. No names, phones or addresses. */
  track(token: string) {
    return this.tx.withTx(async (tx) => {
      const [c] = await tx.select().from(checkoutOrders).where(and(eq(checkoutOrders.token, token), eq(checkoutOrders.kind, 'shop')));
      const order = await this.support.order(tx, found(c, 'Order').orderRef);
      const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, order.id));
      const names = await this.support.names(tx, lines.map((l) => l.variantId));
      return {
        ref: order.ref,
        status: order.status,
        total: totalOf(await this.repo.plainLines(tx, order)),
        lines: lines.map((l) => ({ name: names.get(l.variantId)?.name ?? 'Item', quantity: l.qty, amount: l.unitPrice * BigInt(l.qty) - l.discount })),
        timeline: [
          { label: 'Ordered', at: order.placedAt },
          { label: 'Confirmed', at: order.confirmedAt },
          { label: order.pickup ? 'Ready to collect' : 'Packed', at: order.packedAt },
          ...(order.pickup ? [] : [{ label: 'Out for delivery', at: order.dispatchedAt }]),
          { label: order.pickup ? 'Collected' : 'Delivered', at: order.deliveredAt },
        ],
      };
    });
  }
}
