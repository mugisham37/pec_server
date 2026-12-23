import { createHmac, timingSafeEqual } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { Database, Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { companies } from '../../database/schema/common.js';
import { customers, orders } from '../../database/schema/ecommerce.js';
import { promotions } from '../../database/schema/commerce.js';
import { businessAccounts, claims, quotes } from '../../database/schema/shop.js';
import { promotionBody, priceListBody } from '../../checkout/checkout.schemas.js';
import { SellingService } from '../../checkout/selling.service.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { allow, found, tenant, supervise } from '../access.js';
import { OrdersService } from '../orders.service.js';
import { orderTotal } from '../queries.js';
import { PartiesService } from '../parties.service.js';
import { ReturnsService } from '../returns.service.js';
import { StockRepository } from '../stock.repository.js';
import { CheckoutService } from '../../checkout/checkout.service.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { paged } from './page.js';
import { parse, parseLines, type Section } from './kit.js';
import { newRef, RetailSupport, systemUser } from './support.js';

const amount = z.string().regex(/^\d{1,15}$/).transform((s) => BigInt(s));

/** Business customers, quotes → orders, after-sales claims and WhatsApp intake. */
@Injectable()
export class TradeService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly orderService: OrdersService,
    private readonly support: RetailSupport,
    private readonly config: ConfigService<Env, true>,
    private readonly parties: PartiesService,
    private readonly selling: SellingService,
    @InjectDrizzle() private readonly db: Database,
    private readonly stock: StockRepository,
    private readonly returnsService: ReturnsService,
    private readonly checkout: CheckoutService,
  ) {}

  /** What a customer still owes on live orders. */
  async outstanding(tx: Tx, customerId: string) {
    const [r] = await tx
      .select({ owed: sql<string>`coalesce(sum(${orderTotal}), 0)` })
      .from(orders)
      .where(and(eq(orders.customerId, customerId), eq(orders.paymentStatus, 'unpaid'), sql`${orders.status} not in ('draft', 'cancelled')`));
    return BigInt(r!.owed);
  }

  readonly accounts: Section = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const rows = await tx.select({ a: businessAccounts, name: customers.name, slug: customers.slug }).from(businessAccounts).innerJoin(customers, eq(customers.id, businessAccounts.customerId)).limit(200);
        const items = [];
        for (const { a, name, slug } of rows) items.push({ ...a, name, customer: slug, outstanding: await this.outstanding(tx, a.customerId) });
        return items;
      }),
    create: (user, body) => {
      supervise(user);
      const input = parse(z.object({ customer: z.string(), creditLimit: amount, termsDays: z.coerce.number().int().min(0).max(120).default(30) }), body);
      return this.tx.withTx(async (tx) => {
        const c = await this.support.customer(tx, input.customer);
        const set = { creditLimit: input.creditLimit, termsDays: input.termsDays };
        const [row] = await tx.insert(businessAccounts).values({ ...tenant(), customerId: c.id, ...set }).onConflictDoUpdate({ target: [businessAccounts.companyId, businessAccounts.customerId], set }).returning();
        await this.support.audit('business-account', row!, c.name, `Credit limit ${input.creditLimit} RWF for ${c.name}`);
        return row;
      });
    },
  };

  readonly quotes: Section = {
    list: (_u, q) =>
      this.tx.withTx(async (tx) => {
        const page = await paged(
          tx,
          sql`select q.ref as id, q.ref, c.name as customer, q.total, q.valid_until as "validUntil", q.status, q.order_ref as "orderRef", q.created_at as "createdAt"
              from commerce.quotes q join ecommerce.customers c on c.id = q.customer_id where q.company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'total', 'validUntil', 'customer'], fallback: '-createdAt', search: ['ref', 'customer', 'orderRef'], status: true, money: ['total'] },
        );
        for (const r of page.items) r.actions = r.status === 'sent' ? ['accept', 'decline', 'convert'] : r.status === 'accepted' ? ['convert'] : [];
        return page;
      }),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(z.object({ customer: z.string(), lines: z.string().max(5000), validUntil: z.iso.date() }), body);
      return this.tx.withTx(async (tx) => {
        const c = await this.support.customer(tx, input.customer);
        const lines = parseLines(input.lines);
        const hits = await this.support.variantsBySku(tx, lines.map((l) => l.sku));
        const priced = lines.map((l) => {
          const { variant, product } = hits.get(l.sku)!;
          return { variantId: variant.id, qty: l.qty, unitPrice: l.price ?? variant.price ?? product.price };
        });
        const total = priced.reduce((n, l) => n + l.unitPrice * BigInt(l.qty), 0n);
        const ref = newRef('QT');
        const [row] = await tx
          .insert(quotes)
          .values({ ...tenant(), ref, customerId: c.id, validUntil: input.validUntil, total, lines: priced.map((l) => ({ ...l, unitPrice: String(l.unitPrice) })) })
          .returning();
        await this.support.audit('quote', row!, ref, `Quote ${ref} for ${c.name}: ${total} RWF`, 'create');
        await this.support.tell(c, 'generic', { ref }, `PEC quote ${ref}: ${total} RWF, valid until ${input.validUntil}.`);
        return row;
      });
    },
    verbs: {
      accept: (user, ref) => (allow(user), this.tx.withTx((tx) => this.decide(tx, ref, 'accepted'))),
      decline: (user, ref) => (allow(user), this.tx.withTx((tx) => this.decide(tx, ref, 'declined'))),
      /** An order on credit, invoiced through Finance. */
      convert: async (user, ref) => {
        allow(user, 'create');
        const q = await this.tx.withTx(async (tx) => {
          const quote = found((await tx.select().from(quotes).where(eq(quotes.ref, ref)).for('update'))[0], 'Quote');
          if (quote.status === 'converted' || quote.status === 'declined') throw new AppError('conflict', `This quote is ${quote.status}.`);
          if (quote.validUntil < this.clock.today()) throw new AppError('conflict', 'This quote has expired.');
          const [account] = await tx.select().from(businessAccounts).where(eq(businessAccounts.customerId, quote.customerId));
          if (!account) throw new AppError('conflict', 'Set up a credit account for this customer first.');
          const owed = await this.outstanding(tx, quote.customerId);
          if (owed + quote.total > account.creditLimit) throw new AppError('conflict', `Over the credit limit: ${owed} owed + ${quote.total} exceeds ${account.creditLimit} RWF.`);
          await tx.update(quotes).set({ status: 'converted' }).where(eq(quotes.id, quote.id));
          return quote;
        });
        const draft = await this.orderService.createDraft(user);
        const orderRef = (draft as unknown as { ref: string }).ref;
        await this.orderService.saveDraft(user, orderRef, {
          customerId: q.customerId,
          lines: q.lines.map((l) => ({ variantId: l.variantId, qty: l.qty, discount: 0n })),
          pickup: true,
          paymentMethod: 'invoice',
          note: `From quote ${ref}`,
        } as Parameters<OrdersService['saveDraft']>[2]);
        await this.tx.withTx(async (tx) => {
          // The quoted prices hold even if the shelf price has moved.
          const order = await this.support.order(tx, orderRef);
          for (const l of q.lines) await tx.execute(sql`update ecommerce.order_lines set unit_price = ${l.unitPrice}::bigint where order_id = ${order.id} and variant_id = ${l.variantId}`);
          await tx.update(quotes).set({ orderRef }).where(eq(quotes.id, q.id));
        });
        await this.orderService.place(user, orderRef, { mode: 'invoice' } as Parameters<OrdersService['place']>[2]);
        return { orderRef };
      },
    },
  };

  async decide(tx: Tx, ref: string, status: 'accepted' | 'declined', customerIds?: string[]) {
    const q = found((await tx.select().from(quotes).where(eq(quotes.ref, ref)).for('update'))[0], 'Quote');
    if (customerIds && !customerIds.includes(q.customerId)) throw new AppError('not-found', 'Quote not found.');
    if (q.status !== 'sent') throw new AppError('conflict', `This quote is ${q.status}.`);
    await tx.update(quotes).set({ status }).where(eq(quotes.id, q.id));
    await this.support.audit('quote', q, q.ref, `Quote ${status}`);
  }

  async openClaim(tx: Tx, input: { orderRef: string; kind: 'exchange' | 'warranty' | 'repair'; note: string; serial?: string }) {
    const order = await this.support.order(tx, input.orderRef);
    if (order.status !== 'delivered' && order.status !== 'returned') throw new AppError('conflict', 'Only delivered orders can be claimed on.');
    const ref = newRef('CLM');
    const [row] = await tx.insert(claims).values({ ...tenant(), ref, orderId: order.id, ...input }).returning();
    await this.support.audit('claim', row!, ref, `${input.kind} claim on ${order.ref}`, 'create');
    return row!;
  }

  readonly claims: Section = {
    list: (_u, q) =>
      this.tx.withTx(async (tx) => {
        const page = await paged(
          tx,
          sql`select ref as id, ref, order_ref as "orderRef", kind, note, serial, status, resolution, replacement_ref as "replacementRef", created_at as "createdAt"
              from commerce.claims where company_id = ${tenant().companyId}`,
          q,
          { sorts: ['createdAt', 'ref', 'status'], fallback: '-createdAt', search: ['ref', 'orderRef', 'note', 'serial'], status: true },
        );
        for (const r of page.items) {
          const open = r.status === 'open' || r.status === 'in-progress';
          r.actions = open ? [...(r.status === 'open' ? ['start'] : []), ...(r.kind === 'exchange' ? ['replace'] : []), 'resolve', 'reject'] : [];
        }
        return page;
      }),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(z.object({ orderRef: z.string(), kind: z.enum(['exchange', 'warranty', 'repair']), note: z.string().trim().min(3).max(500), serial: z.string().max(80).optional() }), body);
      return this.tx.withTx((tx) => this.openClaim(tx, input));
    },
    verbs: Object.fromEntries([
      ['replace', (user: SessionUser, ref: string, body: Record<string, unknown>) => this.replace(user, ref, body)] as const,
      ...(['start', 'resolve', 'reject'] as const).map((verb) => [
        verb,
        (user: SessionUser, ref: string, body: Record<string, unknown>) => {
          allow(user);
          const { resolution } = parse(z.object({ resolution: z.string().max(500).optional() }), body);
          if (verb !== 'start' && !resolution) throw new AppError('invalid', 'Say what was done.');
          const status = verb === 'start' ? 'in-progress' : verb === 'resolve' ? 'resolved' : 'rejected';
          return this.tx.withTx(async (tx) => {
            const [row] = await tx.update(claims).set({ status, resolution }).where(and(eq(claims.ref, ref), sql`${claims.status} in ('open', 'in-progress')`)).returning();
            await this.support.audit('claim', found(row, 'Open claim'), ref, `Claim ${status}`);
            return row;
          });
        },
      ] as const),
    ]) as Section['verbs'],
  };

  /** Goods come back, a new order goes out; the customer pays or is paid the difference. */
  private async replace(user: SessionUser, ref: string, body: Record<string, unknown>) {
    allow(user);
    const input = parse(
      z.object({ lines: z.string().max(5000), returns: z.string().max(5000).optional(), condition: z.enum(['restock', 'write-off']).default('restock'), method: z.enum(['momo', 'airtel', 'bank', 'cash']).default('momo') }),
      body,
    );
    const plan = await this.tx.withTx(async (tx) => {
      const claim = found((await tx.select().from(claims).where(eq(claims.ref, ref)).for('update'))[0], 'Claim');
      if (claim.kind !== 'exchange' || (claim.status !== 'open' && claim.status !== 'in-progress')) throw new AppError('conflict', 'This claim is not an open exchange.');
      const [customer] = await tx.select().from(customers).innerJoin(orders, eq(orders.customerId, customers.id)).where(eq(orders.id, claim.orderId)).then((r) => r.map((x) => x.customers));
      const phone = this.support.phoneOf(customer);
      if (!phone) throw new AppError('conflict', 'This customer has no phone number: refund through a return instead.');

      const wanted = parseLines(input.lines);
      const hits = await this.support.variantsBySku(tx, wanted.map((l) => l.sku));
      const lines = wanted.map((l) => {
        const { variant, product } = hits.get(l.sku)!;
        return { variantId: variant.id, qty: l.qty, unitPrice: variant.price ?? product.price, name: product.name, allowNegative: product.allowNegativeStock };
      });
      // Checked before anything comes back, so a sold-out replacement changes nothing.
      const free = await this.stock.free(tx, lines.map((l) => l.variantId));
      const short = lines.find((l) => !l.allowNegative && (free.get(l.variantId) ?? 0) < l.qty);
      if (short) throw new AppError('conflict', `Not enough ${short.name} in stock.`);

      const bought = await this.orderService.returnableLines(tx, claim.orderId);
      let back: { orderLineId: string; qty: number }[];
      if (input.returns) {
        const listed = parseLines(input.returns);
        const coming = await this.support.variantsBySku(tx, listed.map((l) => l.sku));
        back = listed.map((l) => {
          const line = found(bought.find((b) => b.line.variantId === coming.get(l.sku)!.variant.id && b.left >= l.qty), `${l.qty} × ${l.sku} on this order`);
          return { orderLineId: line.line.id, qty: l.qty };
        });
      } else back = bought.filter((b) => b.left > 0).map((b) => ({ orderLineId: b.line.id, qty: b.left }));
      if (!back.length) throw new AppError('conflict', 'Everything on this order was already returned.');
      return { claim, phone, lines, back };
    });
    const returned = await this.returnsService.exchange(user, { orderRef: plan.claim.orderRef, lines: plan.back, writeOff: input.condition === 'write-off', note: `Exchange ${ref}` });
    const result = await this.checkout.replacement(user, {
      originalRef: plan.claim.orderRef,
      claimId: plan.claim.id,
      creditCardId: returned.card.id,
      lines: plan.lines.map(({ variantId, qty, unitPrice }) => ({ variantId, qty, unitPrice })),
      phone: plan.phone,
      method: input.method,
    });
    const resolution = `${returned.returnRef} returned (${returned.credit} RWF), replaced by ${result.orderRef}: ${result.due ? `customer pays ${result.due}` : `refund ${result.refunded}`} RWF`;
    await this.tx.withTx(async (tx) => {
      await tx.update(claims).set({ status: 'resolved', resolution }).where(eq(claims.id, plan.claim.id));
      await this.support.audit('claim', plan.claim, ref, resolution);
    });
    return result;
  }

  readonly promotions: Section = {
    list: async () =>
      (await this.selling.listPromotions()).items.map((p) => ({ ...p, status: p.active ? 'active' : 'off', actions: ['toggle'] })),
    create: (user, body) => {
      allow(user, 'create');
      const input = parse(
        z.object({
          name: z.string(),
          code: z.string().optional(),
          kind: z.string(),
          value: z.string().optional(),
          buyQty: z.coerce.number().optional(),
          getQty: z.coerce.number().optional(),
          minSpend: z.string().optional(),
          limitPerParty: z.coerce.number().optional(),
          limitTotal: z.coerce.number().optional(),
          startsOn: z.iso.date().optional(),
          endsOn: z.iso.date().optional(),
          category: z.string().optional(),
        }),
        body,
      );
      const { startsOn, endsOn, category, ...rest } = input;
      return this.selling.savePromotion(
        parse(promotionBody, {
          ...rest,
          scope: category ? { categories: [category] } : {},
          startsAt: startsOn ? `${startsOn}T00:00:00+02:00` : undefined,
          endsAt: endsOn ? `${endsOn}T23:59:59+02:00` : undefined,
        }),
      );
    },
    verbs: {
      toggle: async (user, id) => {
        allow(user);
        const p = found((await this.selling.listPromotions()).items.find((x) => x.id === id), 'Promotion');
        await this.tx.withTx((tx) => tx.update(promotions).set({ active: !p.active }).where(eq(promotions.id, id)));
      },
    },
  };

  readonly priceLists: Section = {
    list: async () =>
      (await this.selling.listPriceLists()).items.map((l) => ({ ...l, lines: l.items.length, status: l.active ? 'active' : 'off' })),
    /** Lines are "SKU, minimum quantity, price". Below cost needs the store manager. */
    create: async (user, body) => {
      allow(user, 'create');
      const input = parse(z.object({ name: z.string(), lines: z.string().max(20_000), customer: z.string().optional(), startsOn: z.iso.date().optional(), endsOn: z.iso.date().optional() }), body);
      const lines = parseLines(input.lines);
      const resolved = await this.tx.withTx(async (tx) => {
        const hits = await this.support.variantsBySku(tx, lines.map((l) => l.sku));
        const items = lines.map((l) => {
          const { variant, product } = hits.get(l.sku)!;
          if (l.price === undefined) throw new AppError('invalid', `Give a price for ${l.sku}.`);
          if (l.price < product.cost) supervise(user);
          return { type: 'variant' as const, sellableId: variant.id, price: String(l.price), minQty: l.qty };
        });
        const partyId = input.customer ? (await this.support.customer(tx, input.customer)).partyId : null;
        if (input.customer && !partyId) throw new AppError('invalid', 'That customer has no contact record yet.');
        return { items, partyIds: partyId ? [partyId] : [] };
      });
      return this.selling.savePriceList(
        parse(priceListBody, {
          name: input.name,
          ...resolved,
          startsAt: input.startsOn ? `${input.startsOn}T00:00:00+02:00` : undefined,
          endsAt: input.endsOn ? `${input.endsOn}T23:59:59+02:00` : undefined,
        }),
      );
    },
  };

  /** The key a company's WhatsApp/ordering provider signs its calls with. */
  webhookSecret(companyId = CompanyContext.require().companyId) {
    return createHmac('sha256', this.config.get('PII_KEY', { infer: true })).update(`whatsapp-orders:${companyId}`).digest('hex');
  }

  readonly channels: Section = {
    list: async () => {
      const [company] = await this.tx.withTx((tx) => tx.select({ slug: companies.slug }).from(companies).where(eq(companies.id, CompanyContext.require().companyId)));
      return [
        { id: 'whatsapp', channel: 'WhatsApp orders', address: `/api/hooks/whatsapp-orders/${company!.slug}`, secret: this.webhookSecret() },
        { id: 'feed', channel: 'Product feed (social shops, marketplaces)', address: '/api/public/v1/shop/feed.csv', secret: '' },
      ];
    },
  };

  /** A WhatsApp catalogue order becomes a draft for staff to check and place. Repeats are ignored. */
  async whatsappOrder(slug: string, signature: string | undefined, raw: string) {
    const [company] = await this.db.select({ id: companies.id }).from(companies).where(and(eq(companies.slug, slug), eq(companies.status, 'active')));
    const companyId = found(company, 'Company').id;
    const expected = `sha256=${createHmac('sha256', this.webhookSecret(companyId)).update(raw).digest('hex')}`;
    if (!signature || signature.length !== expected.length || !timingSafeEqual(Buffer.from(signature), Buffer.from(expected))) throw new AppError('forbidden', 'Bad signature.');
    const payload = JSON.parse(raw) as { entry?: { changes?: { value?: { contacts?: { profile?: { name?: string } }[]; messages?: { id: string; from: string; order?: { product_items?: { product_retailer_id: string; quantity: number }[] } }[] } }[] }[] };
    const values = (payload.entry ?? []).flatMap((e) => e.changes ?? []).map((c) => c.value);
    let created = 0;
    await CompanyContext.run({ companyId }, async () => {
      for (const v of values)
        for (const m of v?.messages ?? []) {
          const items = m.order?.product_items?.filter((i) => Number.isInteger(i.quantity) && i.quantity > 0 && i.quantity <= 100) ?? [];
          if (!items.length) continue;
          const tag = `WhatsApp ${m.id}`.slice(0, 200);
          if ((await this.tx.withTx((tx) => tx.select({ id: orders.id }).from(orders).where(eq(orders.note, tag)))).length) continue;
          const user = systemUser(companyId);
          const lines = await this.tx.withTx(async (tx) => {
            const hits = await this.support.variantsBySku(tx, items.map((i) => i.product_retailer_id));
            return items.map((i) => ({ variantId: hits.get(i.product_retailer_id)!.variant.id, qty: i.quantity }));
          });
          const phone = `+${m.from.replace(/\D/g, '')}`;
          const customerId = await this.tx.withTx((tx) => this.parties.findOrCreateBuyer(tx, { name: v?.contacts?.[0]?.profile?.name ?? 'WhatsApp customer', phone }, ''));
          const draft = (await this.orderService.createDraft(user)) as unknown as { ref: string };
          await this.orderService.saveDraft(user, draft.ref, { customerId, lines, channel: 'whatsapp', note: tag } as Parameters<OrdersService['saveDraft']>[2]);
          created++;
        }
    });
    return { received: true, drafts: created };
  }
}
