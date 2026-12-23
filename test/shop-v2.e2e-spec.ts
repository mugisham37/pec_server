import { createHash, randomUUID } from 'node:crypto';
import request from 'supertest';
import type { INestApplication } from '@nestjs/common';
import { createFixture, emailOf } from './fixtures.js';
import { boot, Client, PASSWORD, sql } from './harness.js';

// Plan §13 flows 23-33. Needs `pnpm db:up` and the retail migration.
describe('shop v2 flows (e2e)', () => {
  let app: INestApplication;
  const who = {} as Record<'store' | 'accountant' | 'ceo' | 'finance', Client>;
  const shop = { 'x-company': 'pec' };
  let variantId: string;

  beforeAll(async () => {
    app = await boot();
    await createFixture(app, { email: 'owner@pec.rw', password: 'Owner-pass-2026' }, PASSWORD);
    for (const key of ['store', 'accountant', 'finance', 'ceo'] as const) who[key] = await Client.signIn(app, emailOf(key));
    await who.finance.post('/accounts', { name: 'Till cash', kind: 'cash', institution: 'PEC', numberMasked: '••0001', openingDate: new Date().toISOString().slice(0, 10), openingBalance: '0' });
    variantId = (await sql(`select id from ecommerce.variants where sku = 'HK-WB-1L'`))[0]!.id!;
  });

  afterAll(() => app.close());

  const anonymous = async (method: 'get' | 'post', path: string, body?: unknown) => {
    const res = await new Client(app).send(method, path, body, { ...shop, 'idempotency-key': randomUUID() });
    if (res.status >= 300) throw new Error(`${path} → ${res.status} ${res.text}`);
    return res.body;
  };
  const onHand = async () => Number((await sql(`select sum(qty) as n from ecommerce.stock_movements where variant_id = $1`, [variantId]))[0]!.n);
  const posted = async (code: string, sourceId: string) =>
    BigInt(
      (
        await sql(
          `select coalesce(sum(l.debit - l.credit), 0) as v from finance.journal_lines l
             join finance.journal_entries e on e.id = l.entry_id join finance.ledger_accounts a on a.id = l.ledger_account_id
            where a.code = $1 and e.source_id = $2`,
          [code, sourceId],
        )
      )[0]!.v!,
    );
  const today = (days = 0) => new Date(Date.now() + days * 86_400_000).toISOString().slice(0, 10);
  const level = async () => Number((await sql(`select on_hand from stock.stock_levels where variant_id = $1 order by on_hand desc limit 1`, [variantId]))[0]!.on_hand);
  /** A guest's order on the public site. */
  const webOrder = async (qty: number, method: string, extra: Record<string, unknown> = {}) => {
    const cart = { lines: [{ type: 'variant', id: variantId, qty }], ...extra };
    const { token } = await anonymous('post', '/api/public/v1/checkout/hold', cart);
    const placed = await anonymous('post', '/api/public/v1/checkout/orders', { ...cart, token, method, address: 'KG 1', area: 'Kimihurura', buyer: { name: 'Online Buyer', phone: '0788300999' } });
    return { token, ...placed } as { token: string; orderRef: string; amount: string; intentId: string | null };
  };
  const payByBank = (intentId: string) => who.ceo.post('/payment-intents/record-manual', { intentId, channel: 'bank', reference: `FT-${randomUUID().slice(0, 8)}` });
  const intentOf = async (ref: string) => (await sql(`select intent_id from commerce.checkout_orders where order_ref = $1`, [ref]))[0]!.intent_id!;
  const orderRow = async (ref: string) => (await sql(`select id, status, payment_status, invoice_id from ecommerce.orders where ref = $1`, [ref]))[0]!;
  const buyer = async () => (await sql(`select c.party_id, c.slug from ecommerce.orders o join ecommerce.customers c on c.id = o.customer_id join commerce.checkout_orders k on k.order_id = o.id order by o.created_at limit 1`))[0]!;

  /** The buyer signed in to their account through an invitation. */
  let session: { headers: Record<string, string> } | undefined;
  const account = async (method: 'get' | 'post', path: string, body?: object) => {
    const server = app.getHttpServer();
    if (!session) {
      const partyId = (await buyer()).party_id!;
      await who.ceo.post(`/parties/${partyId}/invite`);
      const token = `invite-${partyId}`;
      await sql(`update identity.otp_codes set code_hash = $1 where party_id = $2 and purpose = 'invite'`, [createHash('sha256').update(token).digest('hex'), partyId]);
      const signed = await request(server).post('/api/account/v1/auth/verify-code').send({ token }).expect(200);
      const cookies = [signed.headers['set-cookie'] ?? []].flat().map((c) => c.split(';')[0]!);
      session = { headers: { cookie: cookies.join('; '), 'x-csrf-token': cookies.find((c) => c.startsWith('pec_account_csrf='))!.split('=')[1]! } };
    }
    const req = request(server)[method](`/api/account/v1${path}`).set({ ...session.headers, 'idempotency-key': randomUUID() });
    const res = await (body ? req.send(body) : req);
    if (res.status >= 300) throw new Error(`${path} → ${res.status} ${res.text}`);
    return res.body;
  };

  const balanced = async () => expect(await sql(`select entry_id from finance.journal_lines group by entry_id having sum(debit) <> sum(credit)`)).toEqual([]);

  it('23: a product is described, published and visible on the shop', async () => {
    await who.store.post('/retail/catalogue/HK-WB-1L/details', { description: 'Steel bottle', brand: 'PEC', channels: 'web, pos', imageUrl: 'https://example.com/bottle.jpg' });
    const { slug } = (await sql(`select slug from ecommerce.products where sku = 'HK-WB-1L'`))[0]!;
    const page = await anonymous('get', `/api/public/v1/shop/products/${slug}`);
    expect(page.description).toBe('Steel bottle');
    expect(page.images).toContain('https://example.com/bottle.jpg');
    const list = await who.store.get('/retail/catalogue?q=bottle&sort=name&limit=1');
    expect(list.items).toHaveLength(1);
    expect(list.total).toBe(1);
  });

  it('24: online order, paid, packed, delivered with a code; COGS posted', async () => {
    const zone = await who.store.post('/retail/zones', { name: 'Kimihurura', fee: '1500', slots: 'Morning, Afternoon' });
    const before = await onHand();
    const cart = { lines: [{ type: 'variant', id: variantId, qty: 2 }], zoneId: zone.id };
    const price = await anonymous('post', '/api/public/v1/checkout/price', cart);
    expect(price.deliveryFee).toBe('1500');
    const { token } = await anonymous('post', '/api/public/v1/checkout/hold', cart);
    const placed = await anonymous('post', '/api/public/v1/checkout/orders', { ...cart, token, method: 'bank', address: 'KG 1', buyer: { name: 'Online Buyer', phone: '0788300999' } });
    await who.ceo.post('/payment-intents/record-manual', { intentId: placed.intentId, channel: 'bank', reference: 'FT-SHOP-1' });
    const ref = placed.orderRef as string;
    expect(await onHand()).toBe(before - 2);

    await who.store.post(`/retail/fulfilment/${ref}/pack`);
    const me = await who.store.get('/me');
    await who.store.post(`/retail/fulfilment/${ref}/assign`, { riderId: (me.user ?? me).id });
    await who.store.post(`/retail/fulfilment/${ref}/dispatch`);
    const [{ code, order_id }] = (await sql(`select code, order_id from commerce.deliveries where order_ref = $1`, [ref])) as [{ code: string; order_id: string }];
    const wrong = await who.store.send('post', `/retail/my-run/${ref}/deliver`, { code: code === '111111' ? '222222' : '111111' }, { 'idempotency-key': randomUUID() });
    expect(wrong.status).toBe(400);
    await who.store.post(`/retail/my-run/${ref}/deliver`, { code, lat: -1.95, lng: 30.09 });

    expect((await anonymous('get', `/api/public/v1/track/${token}`)).status).toBe('delivered');
    expect(await posted('5050', order_id)).toBe(15_800n); // 2 × 7,900
    await balanced();
  });

  it('25: cash on delivery is confirmed at once, collected by the rider and handed over', async () => {
    const placed = await webOrder(1, 'cash');
    expect(placed.intentId).toBeNull();
    const ref = placed.orderRef;
    expect((await orderRow(ref)).status).toBe('confirmed');
    await who.store.post(`/retail/fulfilment/${ref}/pack`);
    const me = await who.store.get('/me');
    const riderId = (me.user ?? me).id;
    await who.store.post(`/retail/fulfilment/${ref}/assign`, { riderId });
    await who.store.post(`/retail/fulfilment/${ref}/dispatch`);
    const { code } = (await sql(`select code from commerce.deliveries where order_ref = $1`, [ref]))[0]!;
    await who.store.post(`/retail/my-run/${ref}/deliver`, { code, cash: placed.amount });
    await who.ceo.post(`/retail/cod-cash/${riderId}/handover`, { received: placed.amount });
    expect((await orderRow(ref)).payment_status).toBe('paid');
    await balanced();
  });

  it('26: till sale with an EBM receipt, resent without selling twice, then cash-up', async () => {
    await who.store.post('/retail/till/open', { openingFloat: '20000' });
    const before = await onHand();
    const sale = { clientId: randomUUID(), lines: [{ id: variantId, qty: 1 }], tenders: [{ method: 'cash', amount: '15000' }] };
    const receipt = await who.store.post('/retail/till/sales', sale);
    expect(receipt.ebmNumber).toBeTruthy();
    expect((await who.store.post('/retail/till/sales', sale)).orderRef).toBe(receipt.orderRef);
    expect(await onHand()).toBe(before - 1);
    const closed = await who.store.post('/retail/till/close', { counted: '34000' });
    expect(closed.expected).toBe('35000');
    expect(closed.variance).toBe('-1000');
    await balanced();
  });

  it('27: click and collect with a code', async () => {
    const placed = await webOrder(2, 'bank', { pickup: true });
    await payByBank(placed.intentId!);
    await who.store.post(`/retail/fulfilment/${placed.orderRef}/pack`);
    const { code } = (await sql(`select code from commerce.deliveries where order_ref = $1`, [placed.orderRef]))[0]!;
    await who.store.post(`/retail/fulfilment/${placed.orderRef}/collect`, { code });
    expect((await orderRow(placed.orderRef)).status).toBe('delivered');
    await balanced();
  });

  it('28: exchange for more charges the difference; for less refunds it', async () => {
    const delivered = (await sql(`select o.ref, sum(l.qty) as qty from ecommerce.orders o join ecommerce.order_lines l on l.order_id = o.id join commerce.checkout_orders k on k.order_id = o.id where o.status = 'delivered' group by o.ref, o.created_at having sum(l.qty) = 2 order by o.created_at`)) as unknown as { ref: string }[];
    const [first, second] = [delivered[0]!.ref, delivered[1]!.ref];
    await account('post', `/customer/orders/${first}/return`, { resolution: 'exchange', reason: 'Want three' });
    const claimOn = async (ref: string) => (await sql(`select ref from commerce.claims where order_ref = $1`, [ref]))[0]!.ref!;

    const more = await who.store.post(`/retail/claims/${await claimOn(first)}/replace`, { lines: 'HK-WB-1L, 3', method: 'bank' });
    expect(more.due).toBe('15000');
    await payByBank(await intentOf(more.orderRef));
    expect((await orderRow(more.orderRef)).status).toBe('confirmed');

    await who.store.post('/retail/claims', { orderRef: second, kind: 'exchange', note: 'Only one needed' });
    const fewer = await who.store.post(`/retail/claims/${await claimOn(second)}/replace`, { lines: 'HK-WB-1L, 1', method: 'bank' });
    expect(fewer.due).toBe('0');
    expect(fewer.refunded).toBe('15000');
    expect((await orderRow(fewer.orderRef)).status).toBe('confirmed');
    await payByBank(fewer.refundIntentId);
    expect((await sql(`select coalesce(sum(balance), 0) as n from commerce.gift_cards where kind = 'credit'`))[0]!.n).toBe('0');
    await balanced();
  });

  it('29: business customer quote accepted online, ordered on credit and invoiced', async () => {
    const { slug } = await buyer();
    await who.store.post('/retail/business-accounts', { customer: slug, creditLimit: '500000' });
    const quote = await who.store.post('/retail/quotes', { customer: slug, lines: 'HK-WB-1L, 2', validUntil: today(14) });
    await account('post', `/customer/business/${quote.ref}/accept`, {});
    const { orderRef } = await who.store.post(`/retail/quotes/${quote.ref}/convert`);
    expect((await orderRow(orderRef)).invoice_id).toBeTruthy();
    await balanced();
  });

  it('30: purchase, receive, three-way match, landed cost raises the average cost', async () => {
    const supplierId = (await sql(`select id from ecommerce.suppliers limit 1`))[0]!.id!;
    const avg = async () => BigInt((await sql(`select max(avg_cost) as c from stock.stock_levels where variant_id = $1`, [variantId]))[0]!.c!);
    const { po } = await who.store.post('/purchase-orders', { supplierId, lines: [{ variantId, qty: 10, unitCost: '7900' }] });
    for (const [approval] of [await sql(`select id from operations.approvals where subject_id = $1 and status = 'pending'`, [po.id])]) if (approval) await who.ceo.post(`/approvals/${approval.id}/approve`);
    await who.store.post(`/purchase-orders/${po.ref}/receipts`, { lines: [{ variantId, arrived: 10, damaged: 0 }], supplierInvoiceNo: 'INV-30', backOrder: false });
    const wrong = await who.store.post('/retail/supplier-invoices', { poRef: po.ref, number: 'INV-30-A', net: '99000' });
    expect(wrong.status).toBe('exception');
    expect((await who.store.post('/retail/supplier-invoices', { poRef: po.ref, number: 'INV-30', net: '79000' })).status).toBe('matched');

    const before = await avg();
    await who.store.post('/retail/landed-costs', { poRef: po.ref, kind: 'freight', amount: '10000', payee: 'Freight Co', invoiceNo: 'FR-1' });
    expect(await avg()).toBeGreaterThan(before);

    const returned = await who.store.post('/retail/supplier-returns', { poRef: po.ref, sku: 'HK-WB-1L', qty: '1', reason: 'Dented' });
    const billVat = BigInt((await sql(`select coalesce(sum(vat), 0) as v from finance.bills where source_id = $1`, [po.id]))[0]!.v!);
    expect(await posted('1200', returned.id)).toBe(billVat ? -(billVat / 10n) : 0n);
    await balanced();
  });

  it('31: stock count posts the difference', async () => {
    const [{ name }] = (await sql(`select l.name from stock.stock_levels s join locations.locations l on l.id = s.location_id where s.variant_id = $1 order by s.on_hand desc limit 1`, [variantId])) as [{ name: string }];
    const before = await onHand();
    const count = await who.store.post('/retail/counts', { location: name });
    const ref = count.ref ?? count.count.ref;
    await who.store.post(`/retail/counts/${ref}/start`);
    const lines = (await sql(`select l.variant_id, l.expected from stock.stock_count_lines l join stock.stock_counts c on c.id = l.count_id where c.ref = $1`, [ref])) as unknown as { variant_id: string; expected: number }[];
    await who.store.put(`/stock/counts/${ref}/lines`, { lines: lines.map((l) => ({ variantId: l.variant_id, counted: l.variant_id === variantId ? l.expected - 3 : l.expected })) });
    await who.store.post(`/retail/counts/${ref}/submit`);
    await who.ceo.post(`/retail/counts/${ref}/approve`);
    expect(await onHand()).toBe(before - 3);
    await balanced();
  });

  it('31b: a large count difference waits for Finance', async () => {
    const [{ name }] = (await sql(`select l.name from stock.stock_levels s join locations.locations l on l.id = s.location_id where s.variant_id = $1 order by s.on_hand desc limit 1`, [variantId])) as [{ name: string }];
    const before = await onHand();
    const count = await who.store.post('/retail/counts', { location: name });
    const ref = count.ref;
    await who.store.post(`/retail/counts/${ref}/start`);
    const lines = (await sql(`select l.variant_id, l.expected from stock.stock_count_lines l join stock.stock_counts c on c.id = l.count_id where c.ref = $1`, [ref])) as unknown as { variant_id: string; expected: number }[];
    await who.store.put(`/stock/counts/${ref}/lines`, { lines: lines.map((l) => ({ variantId: l.variant_id, counted: l.variant_id === variantId ? l.expected + 20 : l.expected })) });
    await who.store.post(`/retail/counts/${ref}/submit`);
    expect((await who.store.post(`/stock/counts/${ref}/approve`)).pendingApproval).toBe(true);
    expect(await onHand()).toBe(before);
    const approval = (await sql(`select a.id from operations.approvals a join stock.stock_counts c on c.id = a.subject_id where c.ref = $1 and a.status = 'pending'`, [ref]))[0]!;
    await who.finance.post(`/approvals/${approval.id}/approve`);
    expect(await onHand()).toBe(before + 20);
    await balanced();
  });

  it('32: stock is transferred between locations', async () => {
    const [{ name: from }] = (await sql(`select l.name from stock.stock_levels s join locations.locations l on l.id = s.location_id where s.variant_id = $1 order by s.on_hand desc limit 1`, [variantId])) as [{ name: string }];
    await who.ceo.post('/locations', { name: 'Shop floor', kind: 'shop' });
    const total = await onHand();
    const before = await level();
    const transfer = await who.store.post('/retail/transfers', { from, to: 'Shop floor', lines: 'HK-WB-1L, 5' });
    await who.store.post(`/retail/transfers/${transfer.ref}/dispatch`);
    expect(await level()).toBe(before - 5);
    await who.store.post(`/retail/transfers/${transfer.ref}/receive`);
    expect(await onHand()).toBe(total);
    await balanced();
  });

  it('33: a promotion, a gift card and points are applied online and the liability is tracked', async () => {
    await who.store.post('/retail/promotions', { name: 'Ten off', kind: 'percent', value: '10', code: 'SAVE10' });
    const card = await who.store.post('/retail/gift-cards', { amount: '5000', method: 'cash' });
    const points = (await account('get', '/checkout/balance')).points as number;
    expect(points).toBeGreaterThanOrEqual(100);
    const cart = { lines: [{ type: 'variant', id: variantId, qty: 1 }], pickup: true, code: 'SAVE10', redeem: { codes: [card.code], points: 100 } };
    // A guest has no points to spend.
    await expect(webOrder(1, 'bank', cart)).rejects.toThrow(/Sign in/);

    const { token } = await anonymous('post', '/api/public/v1/checkout/hold', cart);
    const placed = await account('post', '/checkout/orders', { ...cart, token, method: 'bank', buyer: { name: 'Online Buyer', phone: '0788300999' } });
    expect(placed.redeemed).toBe('5100');
    expect(placed.amount).toBe('8400'); // 15,000 less 10%, less 5,100
    await payByBank(placed.intentId);
    const { id } = await orderRow(placed.orderRef);
    expect(await posted('2620', id!)).toBe(5_100n);
    expect((await sql(`select balance from commerce.gift_cards where code = $1`, [card.code]))[0]!.balance).toBe('0');
    expect((await account('get', '/checkout/balance')).points).toBe(points - 100);
    await balanced();
  });
});
