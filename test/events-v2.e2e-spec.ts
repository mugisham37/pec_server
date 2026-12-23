/**
 * Plan §13 flows 14-22: planning, on-sale, agents, corporate booking, guests, ticket changes, event day, settlement, postponement.
 * Needs `pnpm db:up` and the v2 migrations.
 */
import { randomUUID } from 'node:crypto';
import type { INestApplication, Type } from '@nestjs/common';
import { CheckoutService } from '../src/checkout/checkout.service.js';
import { CommsService } from '../src/comms/comms.service.js';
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

    await who.finance.post('/accounts', { name: 'Box office cash', kind: 'cash', institution: 'Office', numberMasked: '-', openingBalance: '0', openingDate: day(-1) });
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
    const sent = (await asParty(first!.party, () => get(TicketsService).myAction(first!.id, 'transfer', { name: 'Eric Friend', phone: '0788222444' }))) as unknown as { code: string };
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

  const record = (body: object) => who.events.post('/event-ops/records', body);
  const act = (id: string, action: string, body: object = {}) => who.events.post(`/event-ops/records/${id}/actions/${action}`, body);
  const listOf = async (kind: string, event: string) => (await who.events.get(`/event-ops/records?kind=${kind}&event=${event}`)).items;
  const tryPost = (client: Client, path: string, body: unknown = {}) => client.send('post', path, body, { 'idempotency-key': randomUUID() });

  /** A second event on sale, with room for the other flows. */
  async function onSale(name: string, inDays: number) {
    const ev = await who.events.post('/events', { name, type: 'concert', venue: 'Kigali Convention Centre', date: day(inDays), time: '19:00', endTime: '23:00', capacity: 100 });
    await who.events.put(`/events/${ev.slug}/setup/categories`, { categories: [{ name: 'Standard', price: '10000', quantity: 40, salesStart: day(-1), salesEnd: day(inDays) }] });
    await who.events.put(`/events/${ev.slug}/setup/checkout`, { collectPhone: true, refundsUntilHours: 24, showRemaining: true });
    await who.events.post(`/events/${ev.slug}/publish`);
    const [t] = await sql(`select t.id from events.ticket_types t join events.events e on e.id = t.event_id where e.slug = $1`, [ev.slug]);
    return { slug: ev.slug as string, typeId: t!.id! };
  }
  let other: { slug: string; typeId: string };

  it('flow 14: a templated contract is signed with a code, and the roster shows in the calendar', async () => {
    other = await onSale('Harvest Festival', 30);
    const ceo = await Client.signIn(app, emailOf('ceo'));
    const template = await ceo.post('/document-templates', { name: 'Artist contract', kind: 'artist-contract', body: 'Contract for {{name}} at {{event}}, fee {{fee}}.', variables: [{ name: 'name' }, { name: 'event' }, { name: 'fee' }] });
    let code = '';
    const comms = get(CommsService);
    const real = comms.send.bind(comms);
    const spy = vi.spyOn(comms, 'send').mockImplementation((...args: Parameters<CommsService['send']>) => {
      if (args[0] === 'otp.code') code = String((args[2] as { code: string }).code);
      return real(...args);
    });
    try {
      const artist = await record({ kind: 'artist', event: other.slug, title: 'The Band', amount: '500000', party: { name: 'The Band', phone: '0788444111' }, data: { templateId: template.id } });
      await act(artist.id, 'offer');
      await expect(asParty(artist.partyId, () => get(OpsService).partnerAct(artist.id, 'sign', { name: 'Band Lead' }))).rejects.toThrow(/code/);
      await asParty(artist.partyId, () => get(OpsService).partnerAct(artist.id, 'send-code', {}));
      await asParty(artist.partyId, () => get(OpsService).partnerAct(artist.id, 'sign', { name: 'Band Lead', code }));
      expect((await listOf('artist', other.slug))[0].status).toBe('signed');
    } finally {
      spy.mockRestore();
    }
    await record({ kind: 'permit', event: other.slug, title: 'Public event permit', data: { authority: 'City of Kigali' } });
    await record({ kind: 'shift', event: other.slug, title: 'Door lead', startsAt: `${day(30)}T17:00`, data: { role: 'Door' } });
    const calendar = await who.events.get(`/calendar?from=${day(29)}&to=${day(32)}`);
    expect(JSON.stringify(calendar)).toContain('Door lead');
  });

  it('flow 16: an allocation reserves capacity and the agent sells it from their account', async () => {
    const agent = await record({ kind: 'agent', title: 'Corner Shop', party: { name: 'Corner Shop', phone: '0788555000' }, data: { commissionPercent: 10 } });
    await act(agent.id, 'top-up', { amount: '100000', method: 'cash' });
    await record({ kind: 'allocation', event: other.slug, title: 'Corner Shop 30', data: { agentId: agent.id, ticketTypeId: other.typeId, qty: 30 } });
    // 40 on sale, 30 reserved.
    const over = await pub('/checkout/hold', { lines: [{ type: 'ticket-type', id: other.typeId, qty: 11 }] });
    expect(over.status).toBe(409);
    const [mine] = ((await asParty(agent.partyId, () => get(OpsService).agentAllocations())) as { items: { id: string; left: number }[] }).items;
    expect(mine!.left).toBe(30);
    await asParty(agent.partyId, () => get(OpsService).agentSell(mine!.id, { buyerName: 'Walk In', phone: '0788555111', qty: 2 }));
    const [float] = (await asParty(agent.partyId, () => get(OpsService).agentFloat())).items;
    expect([float!.float, float!.commission]).toEqual([82_000n, 2_000n]);
    expect((await sql(`select sum(qty)::int as n from commerce.holds where token = $1 and status = 'active'`, [mine!.id]))[0]!.n).toBe(28);
    await expectBalancedLedger();
  });

  it('flow 17: a booking is quoted, invoiced, paid and issued to a named list', async () => {
    const booking = await record({ kind: 'booking', event: other.slug, title: 'Acme Ltd', party: { name: 'Acme Ltd', phone: '0788666000' }, data: { ticketTypeId: other.typeId, qty: 3, email: 'events@acme.rw' } });
    await act(booking.id, 'quote');
    await act(booking.id, 'invoice');
    const [invoiced] = await listOf('booking', other.slug);
    expect((await tryPost(who.events, `/api/v1/event-ops/records/${booking.id}/actions/issue`)).status).toBe(409);
    await who.finance.post(`/invoices/${invoiced.data.invoiceRef}/issue`, {});
    const bk = (await who.finance.get('/accounts')).find((a: { slug: string }) => a.slug === 'bk-main');
    await who.finance.post(`/invoices/${invoiced.data.invoiceRef}/payments`, { accountId: bk.id });
    await act(booking.id, 'issue', { csv: 'name,phone\nAline U,0788666111\nEric M' });
    const [done] = await listOf('booking', other.slug);
    const holders = await sql(`select holder from events.tickets t join events.ticket_sales s on s.id = t.sale_id where s.ref = $1 order by holder`, [done.data.orderRef]);
    expect(holders.map((h) => h.holder)).toEqual(['Acme Ltd #3', 'Aline U', 'Eric M']);
    await expectBalancedLedger();
  });

  it('flow 18: a guest is approved against the allowance and answers the invitation', async () => {
    const me = (await who.events.get('/me')).user.id;
    await record({ kind: 'allowance', event: other.slug, title: 'Manager', data: { userId: me, qty: 1 } });
    const guest = await record({ kind: 'guest', event: other.slug, title: 'Mayor', data: { phone: '0788777000' } });
    await act(guest.id, 'approve');
    await act(guest.id, 'invite');
    await pub(`/event-links/${guest.code}`, { answer: 'accept' });
    expect((await listOf('guest', other.slug))[0].status).toBe('accepted');
    const second = await record({ kind: 'guest', event: other.slug, title: 'Friend', data: {} });
    expect((await tryPost(who.events, `/api/v1/event-ops/records/${second.id}/actions/approve`)).status).toBe(409);
  });

  it('flow 20: the counter charges its own fee, keeps the buyer cap, admits once and cashes up', async () => {
    await record({ kind: 'policy', event: other.slug, title: 'Rules', data: { bookingFee: '500', tillFee: '200', perBuyer: 2 } });
    const door = await Client.signIn(app, emailOf('door'));
    const order = (qty: number) => ({ lines: [{ ticketTypeId: other.typeId, qty }], buyerName: 'Counter Buyer', buyerPhone: '0788888000', method: 'cash' });
    const sale = await door.post(`/events/${other.slug}/orders`, order(2));
    expect(sale.total).toBe('20400');
    expect((await tryPost(door, `/api/v1/events/${other.slug}/orders`, order(1))).status).toBe(409);
    await door.post(`/events/${other.slug}/doors/open`);
    const scan = { code: sale.tickets[0].code, gate: 'Main', deviceId: 'door-1' };
    expect((await door.post(`/event-ops/events/${other.slug}/gate`, scan)).verdict).toBe('valid');
    expect((await door.post(`/event-ops/events/${other.slug}/gate`, scan)).verdict).toBe('already-used');
    const cashup = await door.post(`/event-ops/events/${other.slug}/cashup`, { counted: '20400' });
    expect(cashup.data.variance).toBe('0');
    await act(cashup.id, 'sign-off');
    await expectBalancedLedger();
  });

  it('flow 19: a ticket moves to another event, paying the credit difference back', async () => {
    const mine = (await ticketsOf(bought))[2]!;
    // The flow 19 refund has reached the buyer by now.
    for (const r of await sql(`select id from finance.payment_intents where purpose = 'refund' and status in ('created', 'pending')`)) await inCompany(() => get(PaymentsService).markSucceeded(r.id!, { providerRef: `E2E-R-${r.id}` }));
    // 20,000 paid; the other ticket is 10,000 + 500 fee. The buyer asks, staff approve.
    const asked = await asParty(mine.party, () => get(TicketsService).myAction(mine.id, 'exchange', { exchangeTo: other.typeId }));
    expect(asked.status).toBe('pending');
    const [request] = (await listOf('request', slug)).filter((r: { status: string }) => r.status === 'pending');
    await who.events.post(`/event-ops/requests/${request.id}/approve`);
    const [moved] = await sql(`select e.slug, s.total from events.tickets t join events.events e on e.id = t.event_id join events.ticket_sales s on s.id = t.sale_id where t.id = $1`, [mine.id]);
    expect([moved!.slug, moved!.total]).toEqual([other.slug, '10500']);
    await expectBalancedLedger();
  });

  it('flow 22: after a postponement a buyer takes the refund from the link', async () => {
    const third = await onSale('Lake Concert', 40);
    typeId = third.typeId;
    const { orderRef } = await buy('0788999000', 1);
    await who.events.post(`/events/${third.slug}/postpone`, { date: day(50), time: '19:00', reason: 'Venue works' });
    await who.events.post(`/event-ops/events/${third.slug}/offer-choice`);
    const [choice] = await listOf('choice', third.slug);
    await pub(`/event-links/${choice.code}`, { answer: 'refund' });
    expect((await sql(`select status from events.ticket_sales where order_ref = $1`, [orderRef]))[0]!.status).toBe('refunded');
    await expectBalancedLedger();
  });

  it('flow 21: a partner settlement is drawn up, approved by the partner and paid', async () => {
    const partner = await who.events.post('/event-ops/records', { kind: 'partner', event: slug, title: 'Co Promoter Ltd', party: { name: 'Co Promoter Ltd', phone: '0788333555' }, data: { basis: 'revenue', sharePercent: 50 } });
    await who.events.post(`/event-ops/records/${partner.id}/actions/offer`);
    await asParty(partner.partyId, () => get(OpsService).partnerAct(partner.id, 'sign', { name: 'Co Promoter' }));
    await inCompany(() => get(OpsService).settleAll(partner.eventId));
    const [statement] = (await who.events.get(`/event-ops/records?kind=settlement&event=${slug}`)).items;
    // Three sold at 20,000, one refunded and one exchanged away: half of 20,000.
    expect(statement.amount).toBe('10000');
    await asParty(partner.partyId, () => get(OpsService).partnerAct(statement.id, 'approve', {}));
    const { paymentId } = await who.finance.post(`/event-ops/records/${statement.id}/actions/pay`, { method: 'bank' });
    const bk = (await who.finance.get('/accounts')).find((a: { slug: string }) => a.slug === 'bk-main');
    await who.finance.post('/payment-intents/record-manual', { intentId: paymentId, channel: 'bank', accountId: bk.id, reference: 'FT-SETTLE-1' });
    expect((await sql(`select status from events.event_records where id = $1`, [statement.id]))[0]!.status).toBe('paid');
    await expectBalancedLedger();
  });
});
