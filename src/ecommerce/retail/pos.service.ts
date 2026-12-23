import { Injectable, Logger } from '@nestjs/common';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CheckoutService } from '../../checkout/checkout.service.js';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { customers, orderLines, orders, variants, products } from '../../database/schema/ecommerce.js';
import { promotionRedemptions } from '../../database/schema/commerce.js';
import { giftCards, posDiscounts, posSales, posShifts, type Tender } from '../../database/schema/shop.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import { linkParty } from '../../parties/link.js';
import { ProviderRegistry } from '../../providers/provider-registry.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { NumberingService } from '../../shared/numbering/numbering.service.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { uuidv7 } from '../../shared/ids.js';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../../config/env.js';
import { allow, DEPT, found, tenant, supervise } from '../access.js';
import { invoiceSplit, normalizeRwPhone } from '../ecommerce.rules.js';
import { FinanceGateway } from '../finance.gateway.js';
import { StockRepository } from '../stock.repository.js';
import { storedTotal, takeStoredValue } from '../stored-value.js';
import { parse, type Section } from './kit.js';
import { paged } from './page.js';
import { newRef, RetailSupport } from './support.js';

const rwf = z.coerce.string().regex(/^\d{1,15}$/).transform((s) => BigInt(s));
export const saleBody = z.object({
  clientId: z.string().min(8).max(80),
  lines: z.array(z.object({ id: z.uuid(), qty: z.number().int().min(1).max(100) })).min(1).max(50),
  code: z.string().max(40).optional(),
  phone: z.string().max(20).optional(),
  customerName: z.string().max(120).optional(),
  discountId: z.uuid().optional(),
  tenders: z
    .array(z.object({ method: z.enum(['cash', 'momo', 'airtel', 'card', 'bank', 'gift-card', 'points']), amount: z.string().regex(/^[1-9]\d{0,14}$/), reference: z.string().max(80).optional() }))
    .min(1)
    .max(5),
});

/** Till, shifts and cash-up, gift cards, store credit and loyalty (plan §6.3 POS, loyalty). */
@Injectable()
export class PosService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly checkout: CheckoutService,
    private readonly stock: StockRepository,
    private readonly finance: FinanceGateway,
    private readonly ledger: LedgerService,
    private readonly numbering: NumberingService,
    private readonly providers: ProviderRegistry,
    private readonly support: RetailSupport,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private async openShift(tx: Tx, user: SessionUser) {
    const [shift] = await tx.select().from(posShifts).where(and(eq(posShifts.cashierId, user.userId), eq(posShifts.status, 'open'))).for('update');
    if (!shift) throw new AppError('conflict', 'Open your shift first.');
    return shift;
  }

  private async cashTaken(tx: Tx, shiftId: string) {
    const sales = await tx.select({ tenders: posSales.tenders }).from(posSales).where(eq(posSales.shiftId, shiftId));
    return sales.flatMap((s) => s.tenders).filter((t) => t.method === 'cash').reduce((n, t) => n + BigInt(t.amount), 0n);
  }

  /** The till screen: my shift, its takings and my discount requests. */
  till(user: SessionUser) {
    return this.tx.withTx(async (tx) => {
      const [shift] = await tx.select().from(posShifts).where(and(eq(posShifts.cashierId, user.userId), eq(posShifts.status, 'open')));
      if (!shift) return { shift: null, discounts: [] };
      const discounts = await tx.select().from(posDiscounts).where(eq(posDiscounts.shiftId, shift.id)).orderBy(desc(posDiscounts.createdAt)).limit(10);
      return { shift: { id: shift.id, openingFloat: shift.openingFloat, cash: shift.openingFloat + (await this.cashTaken(tx, shift.id)) }, discounts };
    });
  }

  /** Everything sellable at the till, with barcodes, so it keeps scanning offline. */
  catalogue() {
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select({ v: variants, p: products })
        .from(variants)
        .innerJoin(products, eq(products.id, variants.productId))
        .where(and(eq(products.status, 'active'), sql`${products.channels} ? 'pos'`));
      const free = await this.stock.free(tx, rows.map((r) => r.v.id));
      return {
        items: rows.map(({ v, p }) => ({
          id: v.id,
          sku: v.sku,
          barcode: v.barcode ?? p.barcode,
          name: [p.name, ...Object.values((v.options ?? {}) as Record<string, string>)].join(' · '),
          price: v.price ?? p.price,
          stock: free.get(v.id) ?? 0,
        })),
      };
    });
  }

  async open(user: SessionUser, body: unknown) {
    allow(user);
    const { openingFloat } = parse(z.object({ openingFloat: rwf }), body);
    return this.tx.withTx(async (tx) => {
      const [mine] = await tx.select().from(posShifts).where(and(eq(posShifts.cashierId, user.userId), eq(posShifts.status, 'open')));
      if (mine) throw new AppError('conflict', 'You already have an open shift.');
      const [shift] = await tx.insert(posShifts).values({ ...tenant(), cashierId: user.userId, openingFloat }).returning();
      await this.support.audit('pos-shift', shift, 'shift', `Opened till with ${openingFloat} RWF`, 'create');
      return shift;
    });
  }

  /** Cash-up: the difference goes to "till cash over/short" so the cash account matches the drawer. */
  async close(user: SessionUser, body: unknown) {
    allow(user);
    const { counted } = parse(z.object({ counted: rwf }), body);
    return this.tx.withTx(async (tx) => {
      const shift = await this.openShift(tx, user);
      const expected = shift.openingFloat + (await this.cashTaken(tx, shift.id));
      const variance = counted - expected;
      if (variance !== 0n) {
        await this.ledger.moveMoney(tx, {
          accountId: await this.finance.cashAccount(tx),
          amount: variance > 0n ? variance : -variance,
          direction: variance > 0n ? 'in' : 'out',
          ledgerCode: LEDGER.cashShort,
          date: this.clock.today(),
          memo: `Till ${variance > 0n ? 'over' : 'short'} at cash-up`,
          source: { type: 'pos-shift', id: shift.id },
          departmentId: DEPT,
          counterparty: 'Till cash-up',
          reference: 'CASH-UP',
          method: 'cash',
        });
      }
      const [next] = await tx.update(posShifts).set({ status: 'closed', counted, expected, closedAt: this.clock.now() }).where(eq(posShifts.id, shift.id)).returning();
      await this.support.audit('pos-shift', shift, 'shift', `Closed till: expected ${expected}, counted ${counted}`);
      return { ...next, variance };
    });
  }

  requestDiscount(user: SessionUser, body: unknown) {
    allow(user);
    const input = parse(z.object({ amount: rwf, reason: z.string().trim().min(3).max(200) }), body);
    return this.tx.withTx(async (tx) => {
      const shift = await this.openShift(tx, user);
      const [row] = await tx.insert(posDiscounts).values({ ...tenant(), shiftId: shift.id, ...input }).returning();
      await this.support.audit('pos-discount', row, 'discount', `Asked for ${input.amount} RWF off: ${input.reason}`, 'create');
      return row;
    });
  }

  private async buyer(tx: Tx, phone: string | undefined, name: string | undefined) {
    const t = tenant();
    if (phone) {
      const normal = normalizeRwPhone(phone);
      if (!normal) throw new AppError('invalid', 'Enter a valid MTN or Airtel number.');
      const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: name || 'Shop customer', phone: normal, role: 'customer' });
      const [known] = await tx.select().from(customers).where(eq(customers.partyId, partyId)).limit(1);
      if (known) return known;
      const [c] = await tx.insert(customers).values({ ...t, partyId, slug: `customer-${uuidv7().slice(-10)}`, name: name || 'Shop customer', kind: 'person' }).returning();
      return c;
    }
    const [walkIn] = await tx.select().from(customers).where(eq(customers.slug, 'walk-in'));
    if (walkIn) return walkIn;
    const [c] = await tx.insert(customers).values({ ...t, slug: 'walk-in', name: 'Walk-in customer', kind: 'person' }).returning();
    return c;
  }

  /** Customer lookup by phone: points and store credit. */
  lookup(phone: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.buyer(tx, phone, undefined);
      const cards = await tx.select({ code: giftCards.code, balance: giftCards.balance }).from(giftCards).where(and(eq(giftCards.partyId, c!.partyId!), sql`${giftCards.balance} > 0`));
      return { name: c!.name, points: await this.support.points(tx, c!.partyId!), cards };
    });
  }

  private async redeem(tx: Tx, tender: Tender, orderRef: string, partyId: string | null) {
    const amount = BigInt(tender.amount);
    const card = tender.method === 'gift-card' ? [(tender.reference ?? '')] : [];
    const used = await takeStoredValue(tx, { orderRef, max: amount, today: this.clock.today(), partyId: partyId ?? undefined, points: tender.method === 'points' ? Number(amount) : 0, codes: card });
    if (storedTotal(used) !== amount) throw new AppError('conflict', tender.method === 'points' ? 'Not enough loyalty points.' : 'The card does not have that much.');
  }

  async sell(user: SessionUser, input: z.output<typeof saleBody>) {
    allow(user, 'create');
    const repeat = async () => this.tx.withTx(async (tx) => (await tx.select().from(posSales).where(eq(posSales.clientId, input.clientId)))[0]);
    const done = await repeat();
    if (done) return this.receipt(done.id);

    const cart = { lines: input.lines.map((l) => ({ type: 'variant' as const, ...l })), code: input.code, pickup: true, channel: 'pos' as const, phone: input.phone };
    const price = await this.checkout.price(cart);
    if (price.error) throw new AppError('invalid', price.error);

    const sale = await this.tx.withTx(async (tx) => {
      const shift = await this.openShift(tx, user);
      const t = tenant();
      let extra = 0n;
      if (input.discountId) {
        const [d] = await tx.select().from(posDiscounts).where(and(eq(posDiscounts.id, input.discountId), eq(posDiscounts.shiftId, shift.id))).for('update');
        if (d?.status !== 'approved') throw new AppError('forbidden', 'That discount is not approved.');
        extra = d.amount;
        await tx.update(posDiscounts).set({ status: 'used' }).where(eq(posDiscounts.id, d.id));
      }
      const total = price.total - extra;
      if (total <= 0n) throw new AppError('invalid', 'The total must be more than 0.');
      const paid = input.tenders.reduce((n, x) => n + BigInt(x.amount), 0n);
      if (paid !== total) throw new AppError('invalid', `Payments add up to ${paid} RWF but the sale is ${total} RWF.`);

      const customer = (await this.buyer(tx, input.phone, input.customerName))!;
      const ref = await this.numbering.next(tx, t.companyId, 'order');
      const now = this.clock.now();
      const first = input.tenders[0]!.method;
      const [o] = await tx
        .insert(orders)
        .values({
          ...t,
          ref,
          customerId: customer.id,
          status: 'delivered',
          paymentStatus: 'paid',
          paymentMethod: first === 'gift-card' || first === 'points' ? 'cash' : first,
          channel: 'walk-in',
          pickup: true,
          deliveryArea: 'Pickup – Main store',
          discount: price.discount + extra,
          discountReason: price.discount + extra ? 'Till discount' : null,
          placedAt: now,
          paidAt: now,
          confirmedAt: now,
          deliveredAt: now,
        })
        .returning();
      await tx.insert(orderLines).values(price.lines.map((l) => ({ ...t, orderId: o.id, variantId: l.id, qty: l.qty, unitPrice: l.unitPrice })));
      await this.stock.move(tx, price.lines.map((l) => ({ variantId: l.id, qty: -l.qty, reason: 'sale' as const, source: { type: 'order' as const, id: o.id } })));

      for (const tender of input.tenders) {
        const amount = BigInt(tender.amount);
        const source = { type: 'order', id: o.id, ref };
        if (tender.method === 'gift-card' || tender.method === 'points') {
          await this.redeem(tx, tender, ref, customer.partyId);
          await this.support.journal(tx, `${tender.method} on ${ref}`, source, LEDGER.storedValue, LEDGER.sales, amount);
          const { vat } = invoiceSplit(amount);
          if (vat) await this.support.journal(tx, `VAT on ${ref}`, source, LEDGER.sales, LEDGER.vat, vat);
        } else {
          await this.finance.sale(tx, { method: tender.method, amount, memo: `Till sale ${ref}`, source, counterparty: customer.name, reference: tender.reference || ref });
        }
      }
      for (const p of price.promotions)
        await tx.insert(promotionRedemptions).values({ ...t, promotionId: p.id, buyerKey: customer.partyId ?? 'walk-in', orderRef: ref, amount: p.amount, status: 'redeemed' });
      const [row] = await tx.insert(posSales).values({ ...t, shiftId: shift.id, clientId: input.clientId, orderId: o.id, orderRef: ref, total, tenders: input.tenders }).returning();
      await this.support.earn(tx, customer.partyId, ref, total);
      await this.support.audit('order', o, ref, `Till sale ${ref}: ${total} RWF`, 'create');
      return row!;
    });
    await this.fiscalise(sale.id);
    return this.receipt(sale.id);
  }

  /** RRA is called outside any transaction; a failure leaves the sale unsigned, to retry. */
  async fiscalise(saleId: string) {
    const [sale] = await this.tx.withTx((tx) => tx.select().from(posSales).where(eq(posSales.id, saleId)));
    if (!sale || sale.ebmNumber) return sale;
    try {
      const fiscal = await this.providers.fiscal(CompanyContext.require().companyId);
      const signed = await fiscal.signReceipt({ reference: sale.orderRef, total: sale.total, vat: invoiceSplit(sale.total).vat });
      await this.tx.withTx((tx) => tx.update(posSales).set({ ebmNumber: signed.ebmNumber, ebmAt: signed.issuedAt }).where(eq(posSales.id, saleId)));
    } catch (error) {
      new Logger('Pos').warn(`EBM receipt for ${sale.orderRef} pending: ${error instanceof Error ? error.message : error}`);
    }
    return sale;
  }

  private receipt(saleId: string) {
    return this.tx.withTx(async (tx) => {
      const [sale] = await tx.select().from(posSales).where(eq(posSales.id, saleId));
      const lines = await tx.select().from(orderLines).where(eq(orderLines.orderId, sale!.orderId));
      const names = await this.support.names(tx, lines.map((l) => l.variantId));
      return {
        orderRef: sale!.orderRef,
        at: sale!.createdAt,
        total: sale!.total,
        vat: invoiceSplit(sale!.total).vat,
        tenders: sale!.tenders,
        ebmNumber: sale!.ebmNumber,
        lines: lines.map((l) => ({ name: names.get(l.variantId)?.name, qty: l.qty, unitPrice: l.unitPrice })),
      };
    });
  }

  readonly discounts: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(tx, sql`select id, reason, amount, status, created_at as "createdAt" from commerce.pos_discounts where company_id = ${tenant().companyId}`, q, { sorts: ['createdAt', 'amount', 'status'], fallback: '-createdAt', search: ['reason'], status: true, money: ['amount'] }),
      ),
    verbs: {
      approve: (user, id) => this.decide(user, id, 'approved'),
      reject: (user, id) => this.decide(user, id, 'rejected'),
    },
  };

  private decide(user: SessionUser, id: string, status: 'approved' | 'rejected') {
    supervise(user);
    return this.tx.withTx(async (tx) => {
      const [d] = await tx.update(posDiscounts).set({ status, decidedById: user.userId }).where(and(eq(posDiscounts.id, id), eq(posDiscounts.status, 'pending'))).returning();
      found(d, 'Pending discount');
      await this.support.audit('pos-discount', d!, 'discount', `Discount ${status}`);
      return d;
    });
  }

  readonly sales: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(tx, sql`select id, order_ref as ref, total, ebm_number as "ebmNumber", created_at as "createdAt" from commerce.pos_sales where company_id = ${tenant().companyId}`, q, { sorts: ['createdAt', 'total', 'ref'], fallback: '-createdAt', search: ['ref', 'ebmNumber'], money: ['total'] }),
      ),
    verbs: { ebm: async (_user, id) => void (await this.fiscalise(id)) },
  };

  readonly shifts: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(
          tx,
          sql`select id, status, opening_float as "openingFloat", expected, counted, counted - expected as variance, created_at as "createdAt" from commerce.pos_shifts where company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'status'], fallback: '-createdAt', status: true, money: ['openingFloat', 'expected', 'counted', 'variance'] },
        ),
      ),
  };

  readonly giftCards: Section = {
    list: (_u, q) =>
      this.tx.withTx((tx) =>
        paged(tx, sql`select id, code, kind, initial, balance, expires_on as "expiresOn", created_at as "createdAt" from commerce.gift_cards where company_id = ${tenant().companyId}`, q, { sorts: ['createdAt', 'balance', 'code'], fallback: '-createdAt', search: ['code', 'kind'], money: ['initial', 'balance'] }),
      ),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(
        z.object({ kind: z.enum(['gift', 'credit']).default('gift'), amount: rwf, phone: z.string().max(20).optional(), method: z.enum(['cash', 'momo', 'airtel', 'card', 'bank']).default('cash'), expiresOn: z.iso.date().optional() }),
        body,
      );
      // Credit given away is a cost and needs someone who can approve.
      if (input.kind === 'credit') supervise(user);
      return this.tx.withTx(async (tx) => {
        const customer = input.phone ? await this.buyer(tx, input.phone, undefined) : undefined;
        // The code alone redeems online, so it is long.
        const code = newRef(input.kind === 'gift' ? 'GC' : 'SC', 12);
        const [card] = await tx.insert(giftCards).values({ ...tenant(), code, kind: input.kind, initial: input.amount, balance: input.amount, partyId: customer?.partyId, expiresOn: input.expiresOn }).returning();
        const source = { type: 'gift-card', id: card!.id, ref: code };
        if (input.kind === 'credit') await this.support.journal(tx, `Store credit ${code}`, source, LEDGER.salesReturns, LEDGER.storedValue, input.amount);
        else
          await this.ledger.moveMoney(tx, {
            accountId: input.method === 'cash' ? await this.finance.cashAccount(tx) : await this.finance.accountFor(tx, input.method),
            amount: input.amount,
            direction: 'in',
            ledgerCode: LEDGER.storedValue,
            date: this.clock.today(),
            memo: `Gift card ${code}`,
            source,
            departmentId: DEPT,
            counterparty: customer?.name ?? 'Gift card buyer',
            reference: code,
            method: input.method,
          });
        await this.support.audit('gift-card', card!, code, `Issued ${input.kind} card ${code} for ${input.amount} RWF`, 'create');
        return card;
      });
    },
  };
}
