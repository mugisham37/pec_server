import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { AccountSummaryRegistry, type UrgentItem } from '../../account/summary.js';
import { Clock } from '../../shared/clock.js';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { checkoutOrders } from '../../database/schema/commerce.js';
import { customers, orderLines, orders, products, purchaseOrderLines, purchaseOrders, returns, suppliers, variants } from '../../database/schema/ecommerce.js';
import { invoices } from '../../database/schema/finance.js';
import { parties, partyAddresses } from '../../database/schema/parties.js';
import { claims, giftCards, loyaltyEntries, quotes, reviews, rfqQuotes, rfqs, supplierInvoices } from '../../database/schema/shop.js';
import { AccountContext, partyScope } from '../../parties/account/account.context.js';
import { AppError } from '../../shared/errors.js';
import { DEPT, found } from '../access.js';
import { OrdersService } from '../orders.service.js';
import { orderTotal } from '../queries.js';
import { ReturnsService } from '../returns.service.js';
import { parse, type Body, type Row } from './kit.js';
import { PurchasingService } from './purchasing.service.js';
import { RetailSupport, systemUser } from './support.js';
import { TradeService } from './trade.service.js';

type AccountSection = { list: () => Promise<Row[]>; create?: (body: Body) => Promise<unknown>; verbs?: Record<string, (id: string, body: Body) => Promise<unknown>> };

/** Every query starts from the signed-in party's own customer or supplier rows. */
@Injectable()
export class AccountRetailService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly returnsService: ReturnsService,
    private readonly orderService: OrdersService,
    private readonly purchasing: PurchasingService,
    private readonly trade: TradeService,
    private readonly support: RetailSupport,
    private readonly summaries: AccountSummaryRegistry,
    private readonly clock: Clock,
  ) {}

  onModuleInit() {
    this.summaries.register({ key: 'shop-customer', urgent: () => this.customerUrgent() });
    this.summaries.register({ key: 'shop-supplier', urgent: () => this.supplierUrgent() });
  }

  /** What the signed-in buyer can spend at checkout. */
  balance() {
    return this.tx.withTx(async (tx) => {
      const cards = await tx
        .select({ code: giftCards.code, kind: giftCards.kind, balance: giftCards.balance })
        .from(giftCards)
        .where(and(partyScope(giftCards.partyId), gt(giftCards.balance, 0n), sql`coalesce(${giftCards.expiresOn}, '9999-12-31') >= ${this.clock.today()}`));
      return { points: await this.support.points(tx, AccountContext.require().partyId), cards };
    });
  }

  private customerUrgent() {
    return this.tx.withTx(async (tx): Promise<UrgentItem[]> => {
      const ids = await this.customerIds(tx);
      if (!ids.length) return [];
      const items: UrgentItem[] = [];
      for (const o of await tx.select().from(orders).where(and(inArray(orders.customerId, ids), sql`${orders.status} in ('dispatched', 'pending')`)).limit(10))
        if (o.status === 'dispatched') items.push({ title: `Order ${o.ref} is on the way`, detail: 'Have your delivery code ready.', href: '/account/customer/orders', priority: 0 });
        else if (o.paymentStatus === 'unpaid') items.push({ title: `Order ${o.ref} is waiting for payment`, href: '/account/customer/orders', priority: 1 });
      for (const q of await tx.select().from(quotes).where(and(inArray(quotes.customerId, ids), eq(quotes.status, 'sent'), sql`${quotes.validUntil} >= ${this.clock.today()}`)).limit(10))
        items.push({ title: `Quote ${q.ref} is waiting for you`, detail: `Valid until ${q.validUntil}`, href: '/account/customer/business', priority: 1 });
      return items;
    });
  }

  private supplierUrgent() {
    return this.tx.withTx(async (tx): Promise<UrgentItem[]> => {
      const ids = await this.supplierIds(tx);
      if (!ids.length) return [];
      const orders_ = await tx
        .select({ ref: purchaseOrders.ref })
        .from(purchaseOrders)
        .where(and(inArray(purchaseOrders.supplierId, ids), eq(purchaseOrders.status, 'sent'), sql`not exists (select 1 from commerce.po_confirmations c where c.purchase_order_id = ${purchaseOrders.id})`))
        .limit(10);
      const asked = (await tx.select().from(rfqs).where(and(eq(rfqs.status, 'open'), sql`${rfqs.closesOn} >= ${this.clock.today()}`)).limit(100)).filter((r) => r.supplierIds.some((s) => ids.includes(s)));
      const sent = await tx.select({ rfqId: rfqQuotes.rfqId }).from(rfqQuotes).where(inArray(rfqQuotes.supplierId, ids));
      return [
        ...orders_.map((o): UrgentItem => ({ title: `Confirm purchase order ${o.ref}`, href: '/account/supplier/purchase-orders', priority: 1 })),
        ...asked.filter((r) => !sent.some((q) => q.rfqId === r.id)).map((r): UrgentItem => ({ title: `Quote requested: ${r.ref}`, detail: `Closes ${r.closesOn}`, href: '/account/supplier/quotes', priority: 1 })),
      ];
    });
  }

  private async customerIds(tx: Tx) {
    return (await tx.select({ id: customers.id }).from(customers).where(partyScope(customers.partyId))).map((r) => r.id);
  }

  private async supplierIds(tx: Tx) {
    return (await tx.select({ id: suppliers.id }).from(suppliers).where(partyScope(suppliers.partyId))).map((r) => r.id);
  }

  /** The customer's own order, or not found. */
  private async mine(tx: Tx, where: ReturnType<typeof eq>) {
    const [o] = await tx.select().from(orders).where(where).for('update');
    if (!o || !(await this.customerIds(tx)).includes(o.customerId!)) throw new AppError('not-found', 'Order not found.');
    return o;
  }

  private readonly orderSection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const ids = await this.customerIds(tx);
        if (!ids.length) return [];
        const rows = await tx
          .select({ id: orders.id, ref: orders.ref, status: orders.status, date: orders.placedAt, total: sql<string>`${orderTotal}`, token: checkoutOrders.token, invoice: invoices.ref })
          .from(orders)
          .leftJoin(checkoutOrders, eq(checkoutOrders.orderId, orders.id))
          .leftJoin(invoices, eq(invoices.id, orders.invoiceId))
          .where(inArray(orders.customerId, ids))
          .orderBy(desc(orders.placedAt))
          .limit(100);
        return rows
          .filter((r) => r.status !== 'draft')
          .map(({ token, invoice, ...r }) => ({ ...r, id: r.ref, trackingUrl: token ? `/shop/track/${token}` : null, invoiceRef: invoice, actions: r.status === 'delivered' ? ['return', 'warranty'] : [] }));
      }),
    verbs: {
      /** A return for everything still returnable, or an exchange claim. */
      return: async (ref, body) => {
        const input = parse(z.object({ resolution: z.enum(['refund', 'exchange']).default('refund'), reason: z.string().trim().min(3).max(500) }), body);
        const order = await this.tx.withTx((tx) => this.mine(tx, eq(orders.ref, ref)));
        if (input.resolution === 'exchange') return void (await this.tx.withTx((tx) => this.trade.openClaim(tx, { orderRef: ref, kind: 'exchange', note: input.reason })));
        const lines = await this.tx.withTx((tx) => this.orderService.returnableLines(tx, order.id));
        // As shop staff, not as the owner: the return window applies to customers too.
        const clerk = { ...systemUser(AccountContext.require().partyId), role: 'department-staff' as const, departmentId: DEPT, permissions: {} };
        await this.returnsService.create(clerk, {
          orderRef: ref,
          lines: lines.filter((l) => l.left > 0).map((l) => ({ orderLineId: l.line.id, qty: l.left })),
          reason: 'changed-mind',
          note: input.reason,
        });
      },
      warranty: async (ref, body) => {
        const input = parse(z.object({ note: z.string().trim().min(3).max(500), serial: z.string().max(80).optional() }), body);
        await this.tx.withTx(async (tx) => {
          await this.mine(tx, eq(orders.ref, ref));
          await this.trade.openClaim(tx, { orderRef: ref, kind: 'warranty', ...input });
        });
      },
    },
  };

  private readonly returnSection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const ids = await this.customerIds(tx);
        if (!ids.length) return [];
        const back = await tx.select({ ref: returns.ref, order: orders.ref, status: returns.status, date: returns.requestedAt }).from(returns).innerJoin(orders, eq(orders.id, returns.orderId)).where(inArray(orders.customerId, ids));
        const claimed = await tx.select({ ref: claims.ref, order: claims.orderRef, status: claims.status, date: claims.createdAt }).from(claims).innerJoin(orders, eq(orders.id, claims.orderId)).where(inArray(orders.customerId, ids));
        return [...back, ...claimed].map((r) => ({ id: r.ref, ...r }));
      }),
  };

  private readonly loyaltySection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const { partyId } = AccountContext.require();
        const points = await this.support.points(tx, partyId);
        const cards = await tx.select().from(giftCards).where(partyScope(giftCards.partyId));
        const history = await tx.select().from(loyaltyEntries).where(partyScope(loyaltyEntries.partyId)).orderBy(desc(loyaltyEntries.createdAt)).limit(50);
        return [
          ...(history.length ? [{ id: 'balance', description: 'Points balance', points, balance: points, date: null }] : []),
          ...cards.map((c) => ({ id: c.id, description: `${c.kind === 'gift' ? 'Gift card' : 'Store credit'} ${c.code}`, points: null, balance: c.balance, date: c.createdAt })),
          ...history.map((h) => ({ id: h.id, description: `${h.reason} ${h.orderRef ?? ''}`.trim(), points: h.points, balance: null, date: h.createdAt })),
        ];
      }),
  };

  private readonly addressSection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) =>
        (await tx.select().from(partyAddresses).where(partyScope(partyAddresses.partyId)).orderBy(asc(partyAddresses.label))).map((a) => ({ id: a.id, label: a.label, address: a.line, zone: a.sector })),
      ),
    create: (body) => {
      const input = parse(z.object({ label: z.string().trim().min(1).max(40), address: z.string().trim().min(3).max(300), zone: z.string().max(80).optional() }), body);
      const { partyId, companyId } = AccountContext.require();
      return this.tx.withTx(async (tx) => {
        await tx.insert(partyAddresses).values({ companyId, partyId, label: input.label, line: input.address, sector: input.zone });
      });
    },
    verbs: {
      remove: (id) =>
        this.tx.withTx(async (tx) => {
          const [row] = await tx.select().from(partyAddresses).where(eq(partyAddresses.id, id));
          if (row?.partyId !== AccountContext.require().partyId) throw new AppError('not-found', 'Address not found.');
          await tx.delete(partyAddresses).where(eq(partyAddresses.id, id));
        }),
    },
  };

  /** Quotes to accept, then invoices: together they are the business statement. */
  private readonly businessSection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const ids = await this.customerIds(tx);
        if (!ids.length) return [];
        const offered = await tx.select().from(quotes).where(inArray(quotes.customerId, ids)).orderBy(desc(quotes.createdAt));
        const billed = await tx.select({ i: invoices }).from(invoices).innerJoin(orders, eq(orders.invoiceId, invoices.id)).where(inArray(orders.customerId, ids));
        const owed = (await Promise.all(ids.map((id) => this.trade.outstanding(tx, id)))).reduce((a, b) => a + b, 0n);
        return [
          ...(owed ? [{ id: 'balance', ref: 'Outstanding balance', kind: 'statement', total: owed, status: 'open', date: null, actions: [] }] : []),
          ...offered.map((q) => ({ id: q.ref, ref: q.ref, kind: 'quote', total: q.total, status: q.status, date: q.createdAt, actions: q.status === 'sent' ? ['accept'] : [] })),
          ...billed.map(({ i }) => ({ id: i.ref, ref: i.ref, kind: 'invoice', total: null, status: i.status, date: i.issueDate, actions: [] })),
        ];
      }),
    verbs: { accept: (ref) => this.tx.withTx(async (tx) => this.trade.decide(tx, ref, 'accepted', await this.customerIds(tx))) },
  };

  /** A review needs a delivered order with that product; moderated before it shows. */
  private readonly reviewSection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) =>
        (await tx.select({ r: reviews, product: products.name }).from(reviews).innerJoin(products, eq(products.id, reviews.productId)).where(partyScope(reviews.partyId))).map(({ r, product }) => ({ id: r.id, product, rating: r.rating, body: r.body, status: r.status })),
      ),
    create: (body) => {
      const input = parse(z.object({ product: z.string().max(200), rating: z.coerce.number().int().min(1).max(5), body: z.string().trim().max(2000).default('') }), body);
      const { partyId, companyId } = AccountContext.require();
      return this.tx.withTx(async (tx) => {
        const p = found((await tx.select().from(products).where(eq(products.slug, input.product)))[0], 'Product');
        const ids = await this.customerIds(tx);
        const [bought] = ids.length
          ? await tx.select({ id: orders.id }).from(orders).innerJoin(orderLines, eq(orderLines.orderId, orders.id)).innerJoin(variants, eq(variants.id, orderLines.variantId))
              .where(sql`${inArray(orders.customerId, ids)} and ${orders.status} = 'delivered' and ${variants.productId} = ${p.id}`).limit(1)
          : [];
        if (!bought) throw new AppError('forbidden', 'You can review a product once it has been delivered to you.');
        const [me] = await tx.select({ name: parties.name }).from(parties).where(eq(parties.id, partyId));
        const set = { rating: input.rating, body: input.body, status: 'pending' as const };
        await tx.insert(reviews).values({ companyId, partyId, productId: p.id, name: me!.name.split(' ')[0]!, ...set }).onConflictDoUpdate({ target: [reviews.productId, reviews.partyId], set });
      });
    },
  };

  /* ── supplier ── */

  private async myPo(tx: Tx, ref: string) {
    const [po] = await tx.select().from(purchaseOrders).where(eq(purchaseOrders.ref, ref)).for('update');
    if (!po || !(await this.supplierIds(tx)).includes(po.supplierId)) throw new AppError('not-found', 'Purchase order not found.');
    return po;
  }

  private readonly purchaseSection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const ids = await this.supplierIds(tx);
        if (!ids.length) return [];
        const rows = await tx
          .select({ ref: purchaseOrders.ref, status: purchaseOrders.status, expectedDate: purchaseOrders.expectedAt, total: sql<string>`sum(${purchaseOrderLines.qty} * ${purchaseOrderLines.unitCost})` })
          .from(purchaseOrders)
          .innerJoin(purchaseOrderLines, eq(purchaseOrderLines.purchaseOrderId, purchaseOrders.id))
          .where(inArray(purchaseOrders.supplierId, ids))
          .groupBy(purchaseOrders.id)
          .orderBy(desc(purchaseOrders.createdAt));
        // Drafts and approvals are ours, not the supplier's business yet.
        return rows.filter((r) => !['draft', 'pending-approval'].includes(r.status)).map((r) => ({ id: r.ref, ...r, actions: ['sent', 'partially-received'].includes(r.status) ? ['confirm'] : [] }));
      }),
    verbs: {
      confirm: (ref, body) => {
        const input = parse(z.object({ deliveryDate: z.iso.date(), note: z.string().max(500).optional() }), body);
        return this.tx.withTx(async (tx) => this.purchasing.confirm(tx, await this.myPo(tx, ref), input.deliveryDate, input.note));
      },
    },
  };

  private readonly deliverySection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const ids = await this.supplierIds(tx);
        if (!ids.length) return [];
        const rows = await tx.select({ i: supplierInvoices, po: purchaseOrders.ref }).from(supplierInvoices).innerJoin(purchaseOrders, eq(purchaseOrders.id, supplierInvoices.purchaseOrderId)).where(inArray(supplierInvoices.supplierId, ids)).orderBy(desc(supplierInvoices.createdAt));
        return rows.map(({ i, po }) => ({ id: i.id, ref: i.number, purchaseOrder: po, amount: i.net, status: i.status, date: i.billedOn }));
      }),
    create: (body) => {
      const input = parse(z.object({ purchaseOrder: z.string(), ref: z.string().trim().min(1).max(60), amount: z.coerce.string().regex(/^\d{1,15}$/), date: z.iso.date() }), body);
      return this.tx.withTx(async (tx) => {
        await this.purchasing.recordInvoice(tx, await this.myPo(tx, input.purchaseOrder), { number: input.ref, net: BigInt(input.amount), date: input.date });
      });
    },
  };

  private readonly quoteSection: AccountSection = {
    list: () =>
      this.tx.withTx(async (tx) => {
        const ids = await this.supplierIds(tx);
        if (!ids.length) return [];
        const asked = (await tx.select().from(rfqs).orderBy(desc(rfqs.createdAt)).limit(100)).filter((r) => r.supplierIds.some((s) => ids.includes(s)));
        const sent = await tx.select().from(rfqQuotes).where(inArray(rfqQuotes.supplierId, ids));
        const names = await this.support.names(tx, asked.flatMap((r) => r.lines.map((l) => l.variantId)));
        return asked.map((r) => ({
          id: r.ref,
          ref: r.ref,
          title: r.lines.map((l) => `${l.qty} × ${names.get(l.variantId)?.name}`).join(', '),
          closesAt: r.closesOn,
          status: sent.some((q) => q.rfqId === r.id) ? `${r.status} (quoted)` : r.status,
          actions: r.status === 'open' ? ['submit'] : [],
        }));
      }),
    verbs: {
      submit: (ref, body) => {
        const input = parse(z.object({ amount: z.coerce.string().regex(/^\d{1,15}$/), leadDays: z.coerce.number().int().min(0).max(365), note: z.string().max(500).optional() }), body);
        return this.tx.withTx(async (tx) => {
          const [mine] = await this.supplierIds(tx);
          if (!mine) throw new AppError('not-found', 'Request for quotation not found.');
          await this.purchasing.saveQuote(tx, ref, mine, { total: BigInt(input.amount), leadDays: input.leadDays, note: input.note });
        });
      },
    },
  };

  readonly sections: Record<string, AccountSection> = {
    orders: this.orderSection,
    returns: this.returnSection,
    loyalty: this.loyaltySection,
    addresses: this.addressSection,
    business: this.businessSection,
    reviews: this.reviewSection,
    'purchase-orders': this.purchaseSection,
    deliveries: this.deliverySection,
    quotes: this.quoteSection,
  };
}
