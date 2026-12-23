/**
 * Plan §13 flows 15 (online on-sale), 19 (transfer and refund) and 21 (partner settlement).
 * Needs `pnpm db:up` and the v2 migrations.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication, Type } from '@nestjs/common';
import { CheckoutService } from '../src/checkout/checkout.service.js';
import { OpsService } from '../src/events/ops/ops.service.js';
import { TicketsService } from '../src/events/ops/tickets.service.js';
import { AccountContext } from '../src/parties/account/account.context.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { Clock } from '../src/shared/clock.js';
import { CompanyContext } from '../src/shared/tenancy.js';
import { createFixture, emailOf } from './fixtures.js';
import { boot, Client, PASSWORD, sql } from './harness.js';

describe('events v2 (e2e)', () => {
  let app: INestApplication;
  const who = {} as Record<'events' | 'finance', Client>;
  let companyId: string;
  let slug: string;
  let typeId: string;
  let token: string;
  let bought: string;

  const get = <T>(type: Type<T>) => app.get<T>(type, { strict: false });
  const inCompany = <T>(fn: () => Promise<T>) => CompanyContext.run({ companyId }, fn);
  const asParty = <T>(partyId: string, fn: () => Promise<T>) => inCompany(() => AccountContext.run({ partyId, companyId }, fn));
  const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kigali' }).format(new Date(Date.now() + n * 86_400_000));
  const pub = (path: string, body: unknown) => new Client(app).send('post', `/api/public/v1${path}`, body, { 'idempotency-key': randomUUID(), 'x-company': 'pec' });
  const cart = (qty: number) => ({ lines: [{ type: 'ticket-type', id: typeId, qty }] });

  async function expectBalancedLedger() {
    expect(await sql(`select entry_id from finance.journal_lines group by entry_id having sum(debit) <> sum(credit)`)).toEqual([]);
  }

  /** Holds, orders with MoMo and lets the provider succeed (the worker is not running here). */
  async function buy(phone: string, qty: number) {
    const held = await pub('/checkout/hold', cart(qty));
    expect(held.status).toBeLessThan(300);
    const order = await pub('/checkout/orders', { ...cart(qty), token: held.body.token, buyer: { name: 'Aline Buyer', phone }, method: 'momo' });
    expect(order.status).toBeLessThan(300);
    await inCompany(() => get(PaymentsService).markSucceeded(order.body.intentId, { providerRef: `E2E-${order.body.orderRef}` }));
    return order.body as { orderRef: string };
  }
  const ticketsOf = (orderRef: string) =>
    sql<{ id: string; code: string; party: string }>(
      `select t.id, t.code, s.party_id as party from events.tickets t join events.ticket_sales s on s.id = t.sale_id where coalesce(s.order_ref, s.ref) = $1 order by t.id`,
      [orderRef],
    );

  beforeAll(async () => {
    app = await boot();
    await createFixture(app, { email: 'owner@pec.rw', password: 'Owner-pass-2026' }, PASSWORD);
    who.events = await Client.signIn(app, emailOf('events'));
    who.finance = await Client.signIn(app, emailOf('finance'));
    companyId = (await sql(`select id from platform.companies where slug = 'pec'`))[0]!.id!;

    const created = await who.events.post('/events', { name: 'Rooftop Sessions', type: 'concert', venue: 'Kigali Convention Centre', date: day(20), time: '19:00', endTime: '23:00', capacity: 5 });
    slug = created.slug;
    await who.events.put(`/events/${slug}/setup/categories`, { categories: [{ name: 'Standard', price: '20000', quantity: 5, salesStart: day(-1), salesEnd: day(20) }] });
    await who.events.put(`/events/${slug}/setup/checkout`, { collectPhone: true, refundsUntilHours: 24, showRemaining: true });
    await who.events.post(`/events/${slug}/publish`);
    typeId = (await sql(`select t.id from events.ticket_types t join events.events e on e.id = t.event_id where e.slug = $1`, [slug]))[0]!.id!;
  });

  afterAll(() => app.close());

  it('flow 15: concurrent holds never oversell', async () => {
    const results = await Promise.all(Array.from({ length: 12 }, () => pub('/checkout/hold', cart(1))));
    expect(results.filter((r) => r.status < 300)).toHaveLength(5);
    expect(results.filter((r) => r.status === 409)).toHaveLength(7);
    token = results.find((r) => r.status < 300)!.body.token;
  });

  it('flow 15: a lapsed hold frees the tickets and can no longer be ordered', async () => {
    const clock = get(Clock);
    const real = clock.now.bind(clock);
    const spy = vi.spyOn(clock, 'now').mockImplementation(() => new Date(real().getTime() + 11 * 60_000));
    try {
      await inCompany(() => get(CheckoutService).expire());
      const late = await pub('/checkout/orders', { ...cart(1), token, buyer: { name: 'Late', phone: '0788111222' }, method: 'momo' });
      expect(late.status).toBe(409);
      const again = await pub('/checkout/hold', cart(5));
      expect(again.status).toBeLessThan(300);
      await pub('/checkout/release', { token: again.body.token });
    } finally {
      spy.mockRestore();
    }
  });

  it('flow 15: paying issues tickets and books the money', async () => {
    const { orderRef } = await buy('0788111333', 3);
    expect(await ticketsOf(orderRef)).toHaveLength(3);
    bought = orderRef;
    await expectBalancedLedger();
  });

  it('flow 19: transfer moves the ticket and kills the old code', async () => {
    const [first] = await ticketsOf(bought);
    const sent = (await asParty(first!.party, () => get(TicketsService).myAction(first!.id, 'transfer', { name: 'Eric Friend', phone: '0788222444' }))) as { code: string };
    expect(sent.code).not.toBe(first!.code);
    const mine = await asParty(first!.party, () => get(TicketsService).myTickets());
    expect((mine as { items: unknown[] }).items).toHaveLength(2);
    const old = await new Client(app).send('get', `/api/public/v1/tickets/${first!.code}`, undefined, { 'x-company': 'pec' });
    expect(old.status).toBe(404);
    const [friend] = await sql<{ party_id: string }>(`select party_id from events.tickets where id = $1`, [first!.id]);
    await expect(asParty(friend!.party_id, () => get(TicketsService).myAction(first!.id, 'refund', {}))).rejects.toThrow(/bought/);
  });

  it('flow 19: an approved refund splits the order and sends the money back', async () => {
    const target = (await ticketsOf(bought))[1]!;
    await asParty(target.party, () => get(TicketsService).myAction(target.id, 'refund', { reason: 'Travelling' }));
    const [request] = (await who.events.get(`/event-ops/records?kind=request&event=${slug}`)).items;
    await who.events.post(`/event-ops/requests/${request.id}/approve`);
    expect((await sql(`select status from events.tickets where id = $1`, [target.id]))[0]!.status).toBe('refunded');
    expect((await sql(`select sum(qty)::int as n from events.ticket_sales where order_ref = $1 and status = 'paid'`, [bought]))[0]!.n).toBe(2);
    expect((await sql(`select amount from finance.refunds`)).map((r) => r.amount)).toEqual(['20000']);
    await expectBalancedLedger();
  });

  it('flow 21: a partner settlement is drawn up, approved by the partner and paid', async () => {
    const partner = await who.events.post('/event-ops/records', { kind: 'partner', event: slug, title: 'Co Promoter Ltd', party: { name: 'Co Promoter Ltd', phone: '0788333555' }, data: { basis: 'revenue', sharePercent: 50 } });
    await who.events.post(`/event-ops/records/${partner.id}/actions/offer`);
    await asParty(partner.partyId, () => get(OpsService).partnerAct(partner.id, 'sign', { name: 'Co Promoter' }));
    await inCompany(() => get(OpsService).settleAll(partner.eventId));
    const [statement] = (await who.events.get(`/event-ops/records?kind=settlement&event=${slug}`)).items;
    // Three sold at 20,000, one refunded: half of 40,000.
    expect(statement.amount).toBe('20000');
    await asParty(partner.partyId, () => get(OpsService).partnerAct(statement.id, 'approve', {}));
    const { paymentId } = await who.finance.post(`/event-ops/records/${statement.id}/actions/pay`, { method: 'bank' });
    const bk = (await who.finance.get('/accounts')).find((a: { slug: string }) => a.slug === 'bk-main');
    await who.finance.post('/payment-intents/record-manual', { intentId: paymentId, channel: 'bank', accountId: bk.id, reference: 'FT-SETTLE-1' });
    expect((await sql(`select status from events.event_records where id = $1`, [statement.id]))[0]!.status).toBe('paid');
    await expectBalancedLedger();
  });
});
