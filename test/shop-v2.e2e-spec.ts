import { randomUUID } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import { createFixture, emailOf } from './fixtures.js';
import { boot, Client, PASSWORD, sql } from './harness.js';

// Plan §13 flows 24, 26, 30, 31. Needs `pnpm db:up` and the retail migration.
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
  const balanced = async () => expect(await sql(`select entry_id from finance.journal_lines group by entry_id having sum(debit) <> sum(credit)`)).toEqual([]);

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
});
