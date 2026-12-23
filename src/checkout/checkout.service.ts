import { orders as ordersTable } from '../database/schema/ecommerce.js';
import { deliveryZones } from '../database/schema/shop.js';
import { Injectable, Optional, type OnApplicationBootstrap } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, gt, inArray, lte, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { checkoutOrders, holds, promotionRedemptions } from '../database/schema/commerce.js';
import { claims, giftCards, type StoredValue } from '../database/schema/shop.js';
import { customers } from '../database/schema/ecommerce.js';
import { products, variants } from '../database/schema/ecommerce.js';
import { ticketTypes, venues } from '../database/schema/events.js';
import { stockLevels } from '../database/schema/stock.js';
import { normalizeRwPhone } from '../ecommerce/ecommerce.rules.js';
import { OrdersService } from '../ecommerce/orders.service.js';
import { StockRepository } from '../ecommerce/stock.repository.js';
import { allow } from '../ecommerce/access.js';
import { FinanceGateway } from '../ecommerce/finance.gateway.js';
import { card, pointsBalance, storedTotal, takeStoredValue } from '../ecommerce/stored-value.js';
import { FeatureService } from '../shared/features.js';
import { BoxOfficeService } from '../events/box-office.service.js';
import { EventsRepository, type EventRow } from '../events/events.repository.js';
import { splitVat } from '../events/events.rules.js';
import type { OrderInput } from '../events/events.schemas.js';
import { assertEvents } from '../events/context.js';
import { assertBuyerCap, feeFor, policyOf, priceNow, unlocked } from '../events/ops/policy.js';
import { seatsOf } from '../locations/locations.service.js';
import { PaymentPurposeRegistry, type Intent, type PaymentPurposeHandler } from '../payments/purpose.js';
import { PaymentsService } from '../payments/payments.service.js';
import type { PaymentMethod } from '../domain/common.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { hmac } from '../shared/auth/secrets.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { CompanyContext } from '../shared/tenancy.js';
import type * as s from './checkout.schemas.js';
import { HoldStore, type Limit } from './holds.js';
import { priceCart, spread, unitPrice, type PriceLine } from './pricing.js';
import { SellingService } from './selling.service.js';
import { WaitingRoom } from './waiting-room.js';

type Cart = z.output<typeof s.cartBody>;
export type Paid = { subjectId: string; amount: bigint; method: PaymentMethod; reference?: string };
const HOLD_MS = 10 * 60_000;
/** Time to approve the payment prompt once the order exists. */
const PAY_MS = 15 * 60_000;
/** A customer has longer to pay the difference on an exchange. */
const EXCHANGE_PAY_MS = 3 * 24 * 60 * 60_000;
/** Until a company sets up delivery zones. */
const DEFAULT_DELIVERY_FEE = 2_000n;

type Line = PriceLine & { seatIds?: string[]; name: string };
type Loaded = { kind: 'shop' | 'ticket'; lines: Line[]; event?: EventRow; fee?: bigint };

const who = () => {
  const { companyId, userId } = CompanyContext.require();
  return { companyId, createdBy: userId };
};

/** Cart → price → hold → order + payment intent → paid (fulfil) or expired (release). */
@Injectable()
export class CheckoutService implements OnApplicationBootstrap {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
    private readonly selling: SellingService,
    private readonly store: HoldStore,
    private readonly room: WaitingRoom,
    private readonly stock: StockRepository,
    private readonly orders: OrdersService,
    private readonly boxOffice: BoxOfficeService,
    private readonly eventsRepo: EventsRepository,
    private readonly features: FeatureService,
    private readonly finance: FinanceGateway,
    // Absent in processes without PaymentsModule (they only run `expire`).
    @Optional() private readonly payments?: PaymentsService,
    @Optional() private readonly purposes?: PaymentPurposeRegistry,
  ) {}

  /**
   * Takes over the shop/ticket payment purposes for checkout orders and hands every other order to the
   * staff handlers. Bootstrap runs after all `onModuleInit` registrations.
   */
  onApplicationBootstrap() {
    if (!this.purposes) return;
    for (const [purpose, kind] of [['shop-order', 'shop'], ['ticket-order', 'ticket']] as const) {
      const staff: PaymentPurposeHandler = this.purposes.get(purpose);
      const find = (tx: Tx, id: string | null) =>
        tx.select().from(checkoutOrders).where(and(eq(checkoutOrders.kind, kind), eq(checkoutOrders.orderId, id!))).then((r) => r[0]);
      this.purposes.register({
        purposes: [purpose],
        authorize: (user) => staff.authorize(user),
        describe: async (tx, subject, wanted, user) => {
          if (kind === 'shop' && subject.type === 'exchange-refund') return this.describeExchangeRefund(tx, subject.id!, user);
          const c = subject.id ? await find(tx, subject.id) : undefined;
          if (!c) return staff.describe(tx, subject, wanted, user);
          if (c.status !== 'pending') throw new AppError('conflict', `This order is ${c.status}.`);
          return { amount: c.amount, direction: 'in', partyId: c.partyId, label: `Order ${c.orderRef}` };
        },
        apply: async (tx, intent: Intent, actor, booking) => {
          if (kind === 'shop' && intent.subjectType === 'exchange-refund')
            return this.finance.payStored(tx, { method: booking.method, accountId: booking.accountId, amount: intent.amount, memo: intent.metadata.label ?? 'Exchange refund', source: { type: 'payment-intent', id: intent.id }, counterparty: intent.metadata.name ?? 'Customer', reference: booking.reference });
          if (!(await find(tx, intent.subjectId))) return staff.apply(tx, intent, actor, booking);
          const pay = { subjectId: intent.subjectId!, amount: intent.amount, method: booking.method, reference: booking.reference };
          const result = await (kind === 'shop' ? this.onShopOrderPaid(pay) : this.onTicketOrderPaid(pay));
          // Payments keeps the money in suspense and records why.
          if (!result.ok) throw new AppError('conflict', result.reason);
          return result;
        },
      });
    }
  }

  /** The difference owed on a cheaper exchange: the amount is what the claim says, never what a caller says. */
  private async describeExchangeRefund(tx: Tx, claimId: string, user: SessionUser) {
    allow(user);
    const [c] = await tx.select().from(claims).where(eq(claims.id, claimId));
    if (!c?.refundDue) throw new AppError('conflict', 'Nothing is owed on this exchange.');
    return { amount: c.refundDue, direction: 'out' as const, label: `Exchange refund ${c.ref}` };
  }

  private async intent(purpose: 'shop-order' | 'ticket-order', orderId: string, method: PaymentMethod, phone: string, email?: string) {
    if (!this.payments) return null;
    // The buyer is paying for their own checkout: the staff permission check does not apply.
    const system = { userId: orderId, companyId: CompanyContext.require().companyId, role: 'ceo', departmentId: null, permissions: {}, approvalLimit: 0, accessEndsAt: null, mfa: true } as unknown as SessionUser;
    const intent = await this.payments.createIntent(system, { purpose, subject: { type: purpose, id: orderId }, method, phone, email });
    // Cash and bank wait for a cashier to record them.
    if (method === 'momo' || method === 'airtel' || method === 'card') await this.payments.start(intent.id);
    return intent.id;
  }

  /** The buyer's view of their order, by the secret cart token. */
  status(token: string) {
    return this.tx.withTx(async (tx) => {
      const [c] = await tx.select().from(checkoutOrders).where(eq(checkoutOrders.token, token));
      if (!c) throw new AppError('not-found', 'Order not found.');
      const intent = c.intentId ? await this.payments?.get(c.intentId) : undefined;
      return { orderRef: c.orderRef, amount: c.amount, status: c.status, expiresAt: c.expiresAt, payment: intent && { id: intent.id, status: intent.status, redirectUrl: intent.status === 'pending' ? intent.metadata.redirectUrl : undefined } };
    });
  }

  /** The buyer retries a failed or expired payment of their still-open order, from its status page. */
  async retryPayment(token: string, input: { method: 'momo' | 'airtel' | 'card'; phone: string }) {
    const phone = normalizeRwPhone(input.phone);
    if (!phone) throw new AppError('invalid', 'Enter a valid MTN or Airtel number (07X XXX XXXX).');
    const [c] = await this.tx.withTx((tx) => tx.select().from(checkoutOrders).where(eq(checkoutOrders.token, token)));
    if (!c) throw new AppError('not-found', 'Order not found.');
    if (c.status !== 'pending' || c.expiresAt <= this.clock.now()) throw new AppError('conflict', 'This order can no longer be paid. Please order again.');
    if (c.intentId) await this.payments!.payAgain(c.intentId, { method: input.method, phone });
    else {
      // The first attempt never got as far as a payment request.
      const intentId = await this.intent(c.kind === 'shop' ? 'shop-order' : 'ticket-order', c.orderId, input.method, phone);
      await this.tx.withTx((tx) => tx.update(checkoutOrders).set({ intentId }).where(eq(checkoutOrders.id, c.id)));
    }
    return this.status(token);
  }

  private staff(channel: Cart['channel']) {
    // Set by the staff controller only; the public one always has no user.
    return !!CompanyContext.require().userId && channel !== 'web';
  }

  private buyerKey(partyId: string | undefined, phone: string | undefined) {
    if (partyId) return partyId;
    const to = phone && normalizeRwPhone(phone);
    return to ? hmac(this.config.get('PII_KEY', { infer: true }), `buyer:${to.replaceAll(' ', '')}`) : undefined;
  }

  /** Looks the cart up in the catalogue: one cart is either shop goods or tickets for one event. */
  private async load(tx: Tx, cart: Cart, lock: boolean): Promise<Loaded> {
    const types = new Set(cart.lines.map((l) => l.type));
    if (types.size > 1) throw new AppError('invalid', 'Buy tickets and shop items separately.');
    if (new Set(cart.lines.map((l) => l.id)).size !== cart.lines.length) throw new AppError('invalid', 'List each item once.');
    const ids = cart.lines.map((l) => l.id);
    if (types.has('variant')) {
      await this.features.assert(CompanyContext.require().companyId, 'ecommerce');
      if (lock) await this.stock.lockVariants(tx, ids);
      const rows = await tx.select({ variant: variants, product: products }).from(variants).innerJoin(products, eq(products.id, variants.productId)).where(inArray(variants.id, ids));
      return {
        kind: 'shop',
        lines: cart.lines.map((l) => {
          const row = rows.find((r) => r.variant.id === l.id);
          if (!row || row.product.status !== 'active' || !row.product.channels.includes(cart.channel === 'pos' || cart.channel === 'whatsapp' ? cart.channel : 'web')) throw new AppError('not-found', 'A product in your cart is no longer sold.');
          return { type: 'variant', id: l.id, qty: l.qty, unitPrice: row.variant.price ?? row.product.price, productId: row.product.id, category: row.product.category, name: row.product.name };
        }),
      };
    }
    const found = await tx.select().from(ticketTypes).where(inArray(ticketTypes.id, ids));
    if (found.length !== ids.length || new Set(found.map((t) => t.eventId)).size !== 1) throw new AppError('invalid', 'Choose tickets for one event.');
    const ev = await this.eventsRepo.event(tx, { id: found[0].eventId }, lock);
    await this.features.assert(CompanyContext.require().companyId, 'events');
    if (ev.status !== 'on-sale' || ev.endsAt <= this.clock.now()) throw new AppError('conflict', `${ev.name} isn't on sale.`);
    const today = this.clock.today();
    const open = await unlocked(tx, ev.id, cart.accessCode, today);
    const bookingFee = feeFor(await policyOf(tx, ev.id), cart.channel);
    const prices = new Map<string, bigint>();
    for (const l of cart.lines) prices.set(l.id, await priceNow(tx, found.find((x) => x.id === l.id)!, l.qty, today));
    return {
      kind: 'ticket',
      fee: bookingFee,
      event: ev,
      lines: cart.lines.map((l) => {
        const t = found.find((x) => x.id === l.id)!;
        if (t.paused || today < t.salesStart || today > t.salesEnd || (t.inviteOnly && !this.staff(cart.channel) && !open.has(t.id))) throw new AppError('conflict', `${t.name} is not on sale.`);
        if (t.maxPerOrder && l.qty > t.maxPerOrder) throw new AppError('invalid', `Max ${t.maxPerOrder} ${t.name} per order.`);
        if (l.seatIds && new Set(l.seatIds).size !== l.qty) throw new AppError('invalid', 'Choose one seat per ticket.');
        return { type: 'ticket-type', id: l.id, qty: l.qty, unitPrice: prices.get(l.id)!, eventId: ev.id, seatIds: l.seatIds, name: t.name };
      }),
    };
  }

  private async quote(tx: Tx, cart: Cart, loaded: Loaded, phone: string | undefined) {
    const now = this.clock.now();
    // A guest's party is never taken from the request: it would hand out another customer's prices.
    const partyId = this.staff(cart.channel) ? cart.partyId : undefined;
    const lists = await this.selling.lists(tx);
    const lines = loaded.lines.map((l) => ({ ...l, unitPrice: unitPrice(l.unitPrice, l, lists, now, partyId) }));
    const delivered = loaded.kind === 'shop' && !cart.pickup && cart.channel !== 'pos';
    const deliveryFee = delivered ? ((await this.zone(tx, cart.zoneId))?.fee ?? DEFAULT_DELIVERY_FEE) : 0n;
    const buyerKey = this.buyerKey(partyId, phone);
    const price = priceCart(lines, await this.selling.promotions(tx, buyerKey), { now, deliveryFee, code: cart.code });
    // The booking fee is not discountable; it is part of the ticket money and carries VAT.
    const fees = (loaded.fee ?? 0n) * BigInt(lines.reduce((n, l) => n + l.qty, 0));
    const total = price.total + fees;
    return { ...price, ...splitVat(total), total, fees, lines, buyerKey, partyId };
  }

  /** `account` = the signed-in buyer; only they can spend their points. */
  price(cart: Cart, account?: { partyId: string }) {
    return this.tx.withTx(async (tx) => {
      const { buyerKey: _, partyId: __, ...price } = await this.quote(tx, cart, await this.load(tx, cart, false), cart.phone);
      let stored = 0n;
      if (cart.redeem) {
        if (account) stored += BigInt(Math.min(cart.redeem.points, Math.max(0, await pointsBalance(tx, account.partyId))));
        for (const code of new Set(cart.redeem.codes.map((c) => c.toUpperCase()))) stored += (await card(tx, code, this.clock.today())).balance;
      }
      const redeemed = stored > price.total ? price.total : stored;
      return { ...price, redeemed, due: price.total - redeemed };
    });
  }

  private async zone(tx: Tx, id: string | undefined) {
    if (!id) return undefined;
    const [z] = await tx.select().from(deliveryZones).where(and(eq(deliveryZones.id, id), eq(deliveryZones.active, true)));
    if (!z) throw new AppError('invalid', 'Choose a delivery zone.');
    return z;
  }

  private redisKey(kind: 'stock' | 'ticket' | 'seat', refId: string) {
    return `hold:${CompanyContext.require().companyId}:${kind}:${refId}`;
  }

  /** Seats that are held right now or sold. */
  async takenSeats(tx: Tx, eventId: string): Promise<Set<string>> {
    const result = await tx.execute(sql`
      select h.ref_id as id from commerce.holds h where h.kind = 'seat' and h.event_id = ${eventId} and (
        (h.status = 'active' and h.expires_at > ${this.clock.now().toISOString()})
        or (h.status = 'converted' and exists (select 1 from events.ticket_sales s where s.order_ref = h.order_ref and s.event_id = h.event_id and s.status <> 'refunded')))`);
    return new Set((result as unknown as { rows: { id: string }[] }).rows.map((r) => r.id));
  }

  private async venueSeats(tx: Tx, ev: EventRow) {
    const [venue] = ev.venueId ? await tx.select().from(venues).where(eq(venues.id, ev.venueId)) : [];
    return venue?.locationId ? seatsOf(tx, venue.locationId) : [];
  }

  /** What each ticket line takes out of capacity, after checking it fits. Call with the event locked. */
  private async ticketRows(tx: Tx, loaded: Loaded, row: { companyId: string; createdBy: string | undefined; token: string; expiresAt: Date }) {
    const ev = loaded.event!;
    const rows: (typeof holds.$inferInsert)[] = [];
    const limits: (Limit & { name: string })[] = [];
    const snapshot = await this.eventsRepo.snapshot(tx, [ev.id]);
    const all = snapshot.sales.filter((x) => x.status !== 'refunded');
    const seats = await this.venueSeats(tx, ev);
    const sold = await this.takenSeats(tx, ev.id);
    for (const l of loaded.lines) {
      const type = snapshot.types.find((t) => t.id === l.id)!;
      const left = type.quantity - all.filter((x) => x.ticketTypeId === l.id).reduce((n, x) => n + x.qty, 0);
      // Checked in Postgres too (under the event lock), so a flushed Redis can't oversell. Agent allocations are holds too.
      const [{ held }] = await tx
        .select({ held: sql<number>`coalesce(sum(${holds.qty}), 0)`.mapWith(Number) })
        .from(holds)
        .where(and(eq(holds.ticketTypeId, l.id), eq(holds.status, 'active'), gt(holds.expiresAt, this.clock.now())));
      if (l.qty > left - held) throw new AppError('conflict', `${l.name} is no longer available in that quantity.`);
      limits.push({ key: this.redisKey('ticket', l.id), qty: l.qty, limit: left, name: l.name });
      // A seat's price zone is named after the ticket category that sells it.
      const zoned = seats.filter((x) => x.priceZone?.toLowerCase() === l.name.toLowerCase());
      if (zoned.length && !l.seatIds) throw new AppError('invalid', `Choose your ${l.name} seats.`);
      const common = { ...row, ticketTypeId: l.id, eventId: ev.id };
      if (!l.seatIds) rows.push({ ...common, kind: 'ticket', refId: l.id, qty: l.qty });
      for (const seatId of l.seatIds ?? []) {
        const seat = zoned.find((x) => x.id === seatId);
        if (!seat || sold.has(seatId)) throw new AppError('conflict', seat ? `Seat ${seat.row}-${seat.label} was just taken.` : `That seat isn't sold as ${l.name}.`);
        limits.push({ key: this.redisKey('seat', `${ev.id}:${seatId}`), qty: 1, limit: 1, name: `Seat ${seat.row}-${seat.label}` });
        rows.push({ ...common, kind: 'seat', refId: seatId, qty: 1 });
      }
    }
    return { rows, limits };
  }

  /**
   * The counter sale: the same catalogue rules, price, booking fee, buyer cap and capacity check as online,
   * settled at once with the money the cashier took.
   */
  sellAtTill(user: SessionUser, slug: string, input: OrderInput) {
    assertEvents(user, 'sell');
    return this.tx.withTx(async (tx) => {
      const ev = await this.eventsRepo.event(tx, { slug }, true);
      if (ev.status !== 'on-sale' || ev.endsAt <= this.clock.now()) throw new AppError('conflict', `${ev.name} isn't on sale.`);
      const wanted = new Map<string, { qty: number; seatIds: string[] }>();
      for (const l of input.lines.filter((x) => x.qty)) {
        const had = wanted.get(l.ticketTypeId) ?? { qty: 0, seatIds: [] };
        wanted.set(l.ticketTypeId, { qty: had.qty + l.qty, seatIds: [...had.seatIds, ...(l.seatIds ?? [])] });
      }
      if (!wanted.size) throw new AppError('invalid', 'Pick a ticket category and quantity.');
      const phone = input.buyerPhone ? (normalizeRwPhone(input.buyerPhone) ?? input.buyerPhone) : undefined;
      const cart: Cart = {
        lines: [...wanted].map(([id, l]) => ({ type: 'ticket-type' as const, id, qty: l.qty, seatIds: l.seatIds.length ? l.seatIds : undefined })),
        channel: 'box-office',
        pickup: false,
        code: input.code,
        accessCode: input.accessCode,
      };
      const loaded = await this.load(tx, cart, true);
      if (loaded.event!.id !== ev.id) throw new AppError('not-found', 'Ticket category not found.');
      const comp = input.comp;
      const qty = loaded.lines.reduce((n, l) => n + l.qty, 0);
      if (comp) {
        const max = (ev.checkout as { comps?: number } | null)?.comps ?? 0;
        const used = (await this.eventsRepo.snapshot(tx, [ev.id])).sales.filter((x) => x.channel === 'comp' && x.status !== 'refunded').reduce((n, x) => n + x.qty, 0);
        if (used + qty > max) throw new AppError('conflict', `Only ${Math.max(0, max - used)} complimentary tickets left for this event.`);
      } else {
        const { perBuyer } = await policyOf(tx, ev.id);
        if (perBuyer && !phone) throw new AppError('invalid', "Take the buyer's phone: this event limits tickets per buyer.");
        if (phone) await assertBuyerCap(tx, ev.id, phone, qty);
      }
      const { rows } = await this.ticketRows(tx, loaded, { ...who(), token: uuidv7(), expiresAt: this.clock.now() });
      for (const p of (await this.selling.promotions(tx)).map((x) => x.id).sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`promo:${p}`}, 0))`);
      const quote = await this.quote(tx, cart, loaded, phone);
      if (!comp && quote.error) throw new AppError('invalid', quote.error);
      const totals = comp ? quote.lines.map(() => 0n) : this.lineTotals(quote, loaded);
      const sale = await this.boxOffice.recordSale(tx, user, ev, quote.lines.map((l, i) => ({ ticketTypeId: l.id, qty: l.qty, total: totals[i], name: (l as Line).name })), { ...input, buyerPhone: phone });
      const seatRows = rows.filter((r) => r.kind === 'seat');
      // Sold seats are converted holds, which is what the seat map reads.
      if (seatRows.length) await tx.insert(holds).values(seatRows.map((r) => ({ ...r, status: 'converted' as const, orderRef: sale.orderRef })));
      if (!comp && quote.promotions.length)
        await tx.insert(promotionRedemptions).values(quote.promotions.map((p) => ({ ...who(), promotionId: p.id, buyerKey: quote.buyerKey ?? sale.orderRef, orderRef: sale.orderRef, amount: p.amount, status: 'redeemed' as const })));
      return sale;
    });
  }

  /** Per-line money after discounts, with each line's booking fees back on top. */
  private lineTotals(quote: { lines: PriceLine[]; discount: bigint }, loaded: Loaded) {
    return spread(quote.lines.map((l) => l.unitPrice * BigInt(l.qty)), quote.discount).map((t, i) => t + (loaded.fee ?? 0n) * BigInt(quote.lines[i].qty));
  }

  /** Holds the whole cart for 10 minutes. The returned token places the order. */
  async hold(cart: z.output<typeof s.holdBody>) {
    const token = uuidv7();
    const expiresAt = new Date(this.clock.now().getTime() + HOLD_MS);
    let taken: Limit[] = [];
    try {
      await this.tx.withTx(async (tx) => {
        const loaded = await this.load(tx, cart, true);
        const rows: (typeof holds.$inferInsert)[] = [];
        const limits: (Limit & { name: string })[] = [];
        const row = { ...who(), token, expiresAt };
        if (loaded.kind === 'shop') {
          const info = await this.stock.lockVariants(tx, loaded.lines.map((l) => l.id));
          const levels = await this.stock.levels(tx, info);
          for (const l of loaded.lines) {
            const mine = levels.get(l.id)!;
            const { product } = info.get(l.id)!;
            const onHand = mine.reduce((n, x) => n + x.onHand, 0);
            const free = onHand - mine.reduce((n, x) => n + x.reserved, 0);
            if (free < l.qty && !product.allowNegativeStock) throw new AppError('conflict', free > 0 ? `Only ${free} ${l.name} left.` : `${l.name} is sold out.`);
            limits.push({ key: this.redisKey('stock', l.id), qty: l.qty, limit: product.allowNegativeStock ? 1_000_000 : onHand, name: l.name });
            let need = l.qty;
            for (const level of mine) {
              const qty = Math.min(need, Math.max(0, level.onHand - level.reserved));
              if (!qty) continue;
              rows.push({ ...row, kind: 'stock', refId: l.id, locationId: level.locationId, qty });
              await tx.update(stockLevels).set({ reserved: level.reserved + qty }).where(eq(stockLevels.id, level.id));
              need -= qty;
            }
            if (need) {
              rows.push({ ...row, kind: 'stock', refId: l.id, locationId: mine[0].locationId, qty: need });
              await tx.update(stockLevels).set({ reserved: sql`${stockLevels.reserved} + ${need}` }).where(eq(stockLevels.id, mine[0].id));
            }
          }
        } else {
          const ev = loaded.event!;
          if (ev.waitingRoomSize && !this.staff(cart.channel)) await this.room.assertAdmitted(ev.id, cart.queueToken);
          const taken = await this.ticketRows(tx, loaded, row);
          rows.push(...taken.rows);
          limits.push(...taken.limits);
        }
        const failed = await this.store.acquire(token, limits, expiresAt, this.clock.now());
        if (failed >= 0) throw new AppError('conflict', `${limits[failed].name} is no longer available in that quantity.`);
        taken = limits;
        await tx.insert(holds).values(rows);
      });
    } catch (error) {
      await this.store.release(token, taken);
      throw error;
    }
    return { token, expiresAt };
  }

  /** Ends a cart's holds in Postgres; returns what to remove from Redis once the transaction commits. */
  private async settle(tx: Tx, token: string, status: 'converted' | 'released' | 'expired', orderRef?: string) {
    const rows = await tx.update(holds).set({ status, orderRef }).where(and(eq(holds.token, token), eq(holds.status, 'active'))).returning();
    for (const r of rows.filter((x) => x.kind === 'stock'))
      await tx
        .update(stockLevels)
        .set({ reserved: sql`${stockLevels.reserved} - ${r.qty}` })
        .where(and(eq(stockLevels.variantId, r.refId), eq(stockLevels.locationId, r.locationId!)));
    const keys = rows.map((r) => ({ key: this.redisKey(r.kind, r.kind === 'seat' ? `${r.eventId}:${r.refId}` : r.refId), qty: r.qty }));
    const perType = new Map<string, number>();
    for (const r of rows.filter((x) => x.kind === 'seat')) perType.set(r.ticketTypeId!, (perType.get(r.ticketTypeId!) ?? 0) + 1);
    return [...keys, ...[...perType].map(([id, qty]) => ({ key: this.redisKey('ticket', id), qty }))];
  }

  async release(token: string) {
    const keys = await this.tx.withTx(async (tx) => {
      const [order] = await tx.select({ id: checkoutOrders.id }).from(checkoutOrders).where(eq(checkoutOrders.token, token));
      // Once ordered, the hold belongs to the order until it is paid or expires.
      return order ? [] : this.settle(tx, token, 'released');
    });
    await this.store.release(token, keys);
    return { released: keys.length > 0 };
  }

  /** Creates the pending order, then (outside the transaction) its payment intent. */
  async createOrder(input: z.output<typeof s.orderBody>, account?: { partyId: string }) {
    const phone = normalizeRwPhone(input.buyer.phone);
    if (!phone) throw new AppError('invalid', 'Enter a valid MTN or Airtel number (07X XXX XXXX).');
    const expiresAt = new Date(this.clock.now().getTime() + PAY_MS);
    const buyer = { ...input.buyer, phone };
    let done: (() => Promise<unknown>) | undefined;
    const placed = await this.tx.withTx(async (tx) => {
      const loaded = await this.load(tx, input, true);
      const held = await tx.select().from(holds).where(and(eq(holds.token, input.token), eq(holds.status, 'active'))).for('update');
      const live = held.filter((h) => h.expiresAt > this.clock.now());
      const covered = loaded.lines.every((l) => live.filter((h) => (h.ticketTypeId ?? h.refId) === l.id).reduce((n, h) => n + h.qty, 0) === l.qty);
      if (!covered || live.some((h) => !loaded.lines.some((l) => (h.ticketTypeId ?? h.refId) === l.id))) throw new AppError('conflict', 'Your reservation ran out or the cart changed. Please try again.');
      for (const p of (await this.selling.promotions(tx)).map((x) => x.id).sort()) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`promo:${p}`}, 0))`);
      const quote = await this.quote(tx, input, loaded, phone);
      if (quote.error) throw new AppError('invalid', quote.error);
      if (quote.total <= 0n) throw new AppError('invalid', 'The order total must be more than 0.');
      const codes = quote.promotions.flatMap((p) => (p.code ? [p.code] : [])).join(' ');

      if (loaded.kind === 'ticket') await assertBuyerCap(tx, loaded.event!.id, phone, loaded.lines.reduce((n, l) => n + l.qty, 0));
      let order: { id: string; ref: string };
      if (loaded.kind === 'shop') {
        const channels = { web: 'web', whatsapp: 'whatsapp', pos: 'walk-in', 'box-office': 'walk-in', agent: 'phone' } as const;
        order = await this.orders.createOnline(tx, {
          lines: quote.lines.map((l) => ({ variantId: l.id, qty: l.qty, unitPrice: l.unitPrice })),
          discount: quote.discount,
          discountReason: codes || quote.promotions[0]?.name,
          deliveryFee: quote.deliveryFee,
          buyer,
          channel: channels[input.channel],
          method: input.method,
          pickup: input.pickup || input.channel === 'pos',
          area: input.pickup || input.channel === 'pos' ? 'Pickup – Main store' : ((await this.zone(tx, input.zoneId))?.name ?? input.area ?? ''),
          address: input.address,
          slot: input.slot,
        });
        await tx.update(holds).set({ expiresAt, orderRef: order.ref }).where(and(eq(holds.token, input.token), eq(holds.status, 'active')));
      } else {
        const totals = this.lineTotals(quote, loaded);
        const seats = live.filter((h) => h.kind === 'seat');
        const names = seats.length ? (await this.venueSeats(tx, loaded.event!)).filter((x) => seats.some((h) => h.refId === x.id)).map((x) => `${x.row}-${x.label}`) : [];
        const sale = await this.boxOffice.reserveOnline(
          tx,
          loaded.event!,
          quote.lines.map((l, i) => ({ ticketTypeId: l.id, qty: l.qty, total: totals[i] })),
          { buyer, method: input.method, channel: input.channel === 'box-office' || input.channel === 'pos' ? 'box-office' : 'online', note: names.length ? `Seats: ${names.join(', ')}` : undefined },
        );
        order = { id: sale.id, ref: sale.orderRef };
        // The pending sales now count against capacity, so the hold has done its job.
        const keys = await this.settle(tx, input.token, 'converted', order.ref);
        done = () => this.store.release(input.token, keys);
      }
      if (quote.promotions.length)
        await tx.insert(promotionRedemptions).values(quote.promotions.map((p) => ({ ...who(), promotionId: p.id, buyerKey: quote.buyerKey!, orderRef: order.ref, amount: p.amount })));
      let stored: StoredValue | undefined;
      if (input.redeem && (input.redeem.points || input.redeem.codes.length)) {
        if (loaded.kind !== 'shop') throw new AppError('invalid', 'Points and gift cards pay for shop goods only.');
        stored = await takeStoredValue(tx, { orderRef: order.ref, max: quote.total, today: this.clock.today(), partyId: account?.partyId, points: input.redeem.points, codes: input.redeem.codes });
      }
      const due = quote.total - storedTotal(stored);
      // Online "cash" for a delivery is cash on delivery: confirmed now, collected by the rider.
      const cod = loaded.kind === 'shop' && input.channel === 'web' && input.method === 'cash' && !input.pickup;
      if (stored && due > 0n && input.method === 'cash') throw new AppError('invalid', 'To use points or gift cards, pay the rest by mobile money, card or bank.');
      if (cod) {
        await this.settle(tx, input.token, 'converted', order.ref);
        await this.orders.confirmCod(tx, order.id);
      }
      await tx
        .insert(checkoutOrders)
        .values({ ...who(), orderRef: order.ref, kind: loaded.kind, orderId: order.id, token: input.token, channel: input.channel, partyId: quote.partyId, amount: due, storedValue: stored, status: cod ? 'cod' : 'pending', expiresAt });
      return { kind: loaded.kind, orderId: order.id, orderRef: order.ref, amount: due, redeemed: storedTotal(stored), cod };
    });
    await done?.();

    const intentId = placed.cod ? null : await this.collect(placed, input.method, phone, input.buyer.email);
    return { orderRef: placed.orderRef, amount: placed.amount, redeemed: placed.redeemed, intentId, expiresAt };
  }

  /** Asks for the money still due; nothing due means the order is paid already. */
  private async collect(placed: { kind: 'shop' | 'ticket'; orderId: string; orderRef: string; amount: bigint }, method: PaymentMethod, phone: string, email?: string) {
    if (placed.amount === 0n) {
      const result = await this.paid(placed.kind, { subjectId: placed.orderId, amount: 0n, method });
      if (!result.ok) throw new AppError('conflict', result.reason);
      return null;
    }
    const intentId = await this.intent(placed.kind === 'shop' ? 'shop-order' : 'ticket-order', placed.orderId, method, phone, email);
    if (intentId) await this.tx.withTx((tx) => tx.update(checkoutOrders).set({ intentId }).where(and(eq(checkoutOrders.kind, placed.kind), eq(checkoutOrders.orderRef, placed.orderRef))));
    return intentId;
  }

  /**
   * The new order of an exchange: paid first from the returned goods' store credit, the rest through a
   * payment intent. A cheaper swap leaves credit on the card, which is paid back through an intent too.
   */
  async replacement(
    staff: SessionUser,
    input: { originalRef: string; claimId: string; creditCardId: string; lines: { variantId: string; qty: number; unitPrice: bigint }[]; phone: string; method: PaymentMethod },
  ) {
    const phone = normalizeRwPhone(input.phone);
    if (!phone) throw new AppError('invalid', 'The customer needs a valid phone number.');
    const expiresAt = new Date(this.clock.now().getTime() + EXCHANGE_PAY_MS);
    const placed = await this.tx.withTx(async (tx) => {
      const [o] = await tx.select().from(ordersTable).where(eq(ordersTable.ref, input.originalRef));
      const [customer] = await tx.select().from(customers).where(eq(customers.id, o!.customerId!));
      const order = await this.orders.createOnline(tx, {
        lines: input.lines,
        discount: 0n,
        deliveryFee: 0n,
        buyer: { name: customer!.name, phone },
        channel: o!.channel,
        method: input.method,
        pickup: o!.pickup,
        area: o!.deliveryArea,
        address: o!.address ?? undefined,
      });
      const total = input.lines.reduce((n, l) => n + l.unitPrice * BigInt(l.qty), 0n);
      const [credit] = await tx.select().from(giftCards).where(eq(giftCards.id, input.creditCardId));
      const stored = await takeStoredValue(tx, { orderRef: order.ref, max: total, today: this.clock.today(), codes: [credit!.code] });
      const due = total - storedTotal(stored);
      await tx
        .insert(checkoutOrders)
        .values({ ...who(), orderRef: order.ref, kind: 'shop', orderId: order.id, token: uuidv7(), channel: 'web', amount: due, storedValue: stored, expiresAt });
      const surplus = credit!.balance - storedTotal(stored);
      if (surplus > 0n) await tx.update(giftCards).set({ balance: 0n }).where(eq(giftCards.id, credit!.id));
      await tx.update(claims).set({ replacementRef: order.ref, refundDue: surplus || null }).where(eq(claims.id, input.claimId));
      return { kind: 'shop' as const, orderId: order.id, orderRef: order.ref, amount: due, surplus };
    });
    await this.collect(placed, input.method, phone);
    let refundIntentId: string | undefined;
    if (placed.surplus && this.payments) {
      const refund = await this.payments.createIntent(staff, { purpose: 'shop-order', subject: { type: 'exchange-refund', id: input.claimId }, method: input.method, phone });
      refundIntentId = refund.id;
      if (input.method === 'momo' || input.method === 'airtel') await this.payments.start(refund.id);
    }
    return { orderRef: placed.orderRef, due: placed.amount, refunded: placed.surplus, refundIntentId };
  }

  private paid(kind: 'shop' | 'ticket', pay: Paid) {
    return this.tx.withTx(async (tx) => {
      const [c] = await tx.select().from(checkoutOrders).where(and(eq(checkoutOrders.kind, kind), eq(checkoutOrders.orderId, pay.subjectId))).for('update');
      if (!c) throw new AppError('not-found', 'Checkout order not found.');
      if (c.status === 'paid') return { ok: true as const, ref: c.orderRef };
      // Free the shop hold first so the sale can take the very units it was keeping.
      const keys = await this.settle(tx, c.token, 'converted', c.orderRef);
      const result = kind === 'shop' ? await this.orders.confirmOnline(tx, c.orderId, pay) : await this.boxOffice.confirmOnline(tx, c.orderRef, pay);
      if (!result.ok) return result;
      await tx.update(checkoutOrders).set({ status: 'paid' }).where(eq(checkoutOrders.id, c.id));
      await tx.update(promotionRedemptions).set({ status: 'redeemed' }).where(eq(promotionRedemptions.orderRef, c.orderRef));
      // Redis entries left behind (crash before commit) lapse by themselves.
      await this.store.release(c.token, keys);
      return result;
    });
  }

  /** Payment handlers. `ok: false` = the order can't be fulfilled; the caller must roll back and refund. */
  onShopOrderPaid(pay: Paid) {
    return this.paid('shop', pay);
  }

  onTicketOrderPaid(pay: Paid) {
    return this.paid('ticket', pay);
  }

  /** Scheduled every minute, per company: releases lapsed holds and cancels orders never paid. */
  async expire() {
    const now = this.clock.now();
    const due = await this.tx.withTx((tx) =>
      tx.select().from(checkoutOrders).where(and(eq(checkoutOrders.status, 'pending'), lte(checkoutOrders.expiresAt, now))).limit(200),
    );
    for (const c of due)
      await this.tx.withTx(async (tx) => {
        const [fresh] = await tx.select().from(checkoutOrders).where(eq(checkoutOrders.id, c.id)).for('update');
        if (fresh?.status !== 'pending') return;
        if (c.kind === 'shop') await this.orders.expireOnline(tx, c.orderId);
        else await this.boxOffice.expireOnline(tx, c.orderRef);
        await this.settle(tx, c.token, 'expired');
        await tx.update(promotionRedemptions).set({ status: 'released' }).where(eq(promotionRedemptions.orderRef, c.orderRef));
        await tx.update(checkoutOrders).set({ status: 'expired' }).where(eq(checkoutOrders.id, c.id));
      });
    const loose = await this.tx.withTx((tx) => tx.selectDistinct({ token: holds.token }).from(holds).where(and(eq(holds.status, 'active'), lte(holds.expiresAt, now))).limit(500));
    for (const { token } of loose) await this.tx.withTx((tx) => this.settle(tx, token, 'expired'));
  }
}
