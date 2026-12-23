/**
 * Sample data for the browser tests in pec_web/e2e: the shared fixture plus the preconditions of the
 * §13 flows. Writes ids and signed-in cookies to $E2E_STATE. Test data only.
 */
import { createHash } from 'node:crypto';
import { writeFileSync } from 'node:fs';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../src/config/env.js';
import request from 'supertest';
import { blindIndex, encrypt } from '../src/shared/auth/secrets.js';
import { createFixture, emailOf } from './fixtures.js';
import { boot, Client, PASSWORD, sql, totp } from './harness.js';

const OWNER = { email: 'owner@pec.rw', password: 'Owner-pass-2026' };

it('seeds the browser test company', async () => {
  const app = await boot();
  await createFixture(app, OWNER, PASSWORD);
  const piiKey = app.get<ConfigService<Env, true>>(ConfigService, { strict: false }).get('PII_KEY', { infer: true });
  const day = (n: number) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kigali' }).format(new Date(Date.now() + n * 86_400_000));
  const state: Record<string, any> = { password: PASSWORD, owner: OWNER, cookies: {}, totp: {}, day: day(0) };
  const cookiesOf = (client: Client) => Object.fromEntries((client as unknown as { cookies: Map<string, string> }).cookies);

  // Staff sessions; roles that need 2-step are enrolled here and the secret kept for the sign-in test.
  const staff: Record<string, Client> = {};
  for (const [key, email, password] of [
    ...['ceo', 'finance', 'manager', 'events', 'store', 'door', 'staff'].map((k) => [k, emailOf(k), PASSWORD]),
    ['owner', OWNER.email, OWNER.password],
  ] as [string, string, string][]) {
    const client = new Client(app);
    await client.post('/auth/sign-in', { email, password });
    if (['ceo', 'finance', 'owner'].includes(key)) {
      const setup = await client.post('/me/2fa/setup');
      state.totp[key] = setup.uri ?? setup.otpauthUrl;
      await client.post('/me/2fa/enable', { code: totp(state.totp[key]) });
    }
    await client.get('/me');
    staff[key] = client;
    state.cookies[key] = cookiesOf(client);
  }
  const { ceo, finance, manager, events, store } = staff as Record<string, Client>;

  await finance!.post('/accounts', { name: 'Till cash', kind: 'cash', institution: 'PEC', numberMasked: '••0001', openingDate: day(-1), openingBalance: '0' });
  state.companyId = (await sql(`select id from platform.companies where slug = 'pec'`))[0]!.id;

  /** The customer account session of a party, through a staff invitation with a known token. */
  const party = async (key: string, partyId: string) => {
    await ceo!.post(`/parties/${partyId}/invite`);
    const token = `invite-${partyId}`;
    await sql(`update identity.otp_codes set code_hash = $1 where party_id = $2 and purpose = 'invite'`, [createHash('sha256').update(token).digest('hex'), partyId]);
    const res = await request(app.getHttpServer()).post('/api/account/v1/auth/verify-code').send({ token }).expect(200);
    state.cookies[key] = Object.fromEntries([res.headers['set-cookie'] ?? []].flat().map((c: string) => c.split(';')[0]!.split(/=(.*)/s).slice(0, 2)));
    state[`${key}Party`] = partyId;
  };

  // --- Rentals
  const propertyId = (await sql(`select id from real_estate.properties limit 1`))[0]!.id!;
  state.propertyId = propertyId;
  state.propertySlug = (await sql(`select slug from real_estate.properties limit 1`))[0]!.slug;
  await manager!.post(`/properties/${propertyId}/units`, ['B-01', 'B-02'].map((label) => ({ label, type: '2-bed', floor: 1, sizeSqm: 60, rent: '400000' })));
  const unit = async (label: string) => (await sql(`select id from real_estate.units where label = $1`, [label]))[0]!.id!;
  state.vacantUnit = await unit('B-01');
  state.listedUnit = await unit('B-02');
  const listing = await manager!.post('/rentals/listings', { unitId: state.listedUnit, title: 'Listed two bedrooms', bedrooms: 2 });
  await manager!.post(`/rentals/listings/${listing.id}/publish`);

  const landlord = (await sql(`select id, party_id, slug from real_estate.landlords limit 1`))[0]!;
  state.landlordSlug = landlord.slug;
  const phone = '+250788001500';
  await sql(`update identity.parties set phone_enc = $1, phone_bidx = $2 where id = $3`, [encrypt(piiKey, phone), blindIndex(piiKey, phone), landlord.party_id]);
  await party('landlord', landlord.party_id!);
  const lease = (await sql(`select l.id, l.ref, t.party_id from real_estate.leases l join real_estate.tenants t on t.id = l.tenant_id limit 1`))[0]!;
  state.leaseId = lease.id;
  state.leaseRef = lease.ref;
  await manager!.post('/real-estate/jobs/run');
  await party('tenant', lease.party_id!);

  const deal = await manager!.post('/deals', { title: 'House in Rebero', kind: 'house', location: 'Kicukiro', seller: 'A Seller', price: '50000000', commissionPct: 4 });
  state.dealRef = deal.ref;
  const contractor = await manager!.post('/rentals/contractors', { name: 'Fundi Ltd', phone: '+250788555003', trades: 'plumbing' });
  await party('contractor', contractor.partyId);
  const agreement = await manager!.post('/rentals/agreements', { landlordId: landlord.id, feePct: 10, approvalLimit: '50000', start: day(0), end: day(365) });
  await manager!.post(`/rentals/agreements/${agreement.id}/sign`, { signedBy: 'Test Landlord' });

  // --- Events
  const onSale = async (name: string, inDays: number) => {
    const ev = await events!.post('/events', { name, type: 'concert', venue: 'Kigali Convention Centre', date: day(inDays), time: '19:00', endTime: '23:00', capacity: 100, description: `${name}.` });
    await events!.put(`/events/${ev.slug}/setup/categories`, { categories: [{ name: 'Standard', price: '10000', quantity: 60, salesStart: day(-1), salesEnd: day(inDays), maxPerOrder: 10 }] });
    await events!.put(`/events/${ev.slug}/setup/checkout`, { collectPhone: true, refundsUntilHours: 24, showRemaining: true });
    await events!.post(`/events/${ev.slug}/publish`);
    const [t] = await sql(`select t.id, t.event_id from events.ticket_types t join events.events e on e.id = t.event_id where e.slug = $1`, [ev.slug]);
    return { slug: ev.slug as string, typeId: t!.id!, id: t!.event_id!, name };
  };
  state.show = await onSale('Rooftop Sessions', 20);
  state.other = await onSale('Harvest Festival', 30);
  state.doors = await onSale('Tonight Live', 0);
  state.later = await onSale('Lake Concert', 40);
  const record = (body: object) => events!.post('/event-ops/records', body);
  const agent = await record({ kind: 'agent', title: 'Corner Shop', party: { name: 'Corner Shop', phone: '0788555000' }, data: { commissionPercent: 10 } });
  await events!.post(`/event-ops/records/${agent.id}/actions/top-up`, { amount: '100000', method: 'cash' });
  await party('agent', agent.partyId);
  const guest = await record({ kind: 'guest', event: state.other.slug, title: 'Mayor', data: { phone: '0788777000' } });
  const me = (await events!.get('/me')).user.id;
  await record({ kind: 'allowance', event: state.other.slug, title: 'Manager', data: { userId: me, qty: 5 } });
  await events!.post(`/event-ops/records/${guest.id}/actions/approve`);
  await events!.post(`/event-ops/records/${guest.id}/actions/invite`);
  state.guestCode = guest.code;
  const partner = await record({ kind: 'partner', event: state.show.slug, title: 'Co Promoter Ltd', party: { name: 'Co Promoter Ltd', phone: '0788333555' }, data: { basis: 'revenue', sharePercent: 50 } });
  await events!.post(`/event-ops/records/${partner.id}/actions/offer`);
  await party('partner', partner.partyId);

  // --- Shop
  const variant = (await sql(`select v.id, p.slug from ecommerce.variants v join ecommerce.products p on p.id = v.product_id where v.sku = 'HK-WB-1L'`))[0]!;
  state.variantId = variant.id;
  state.productSlug = variant.slug;
  await store!.post('/retail/catalogue/HK-WB-1L/details', { description: 'Steel bottle', brand: 'PEC', channels: 'web, pos' });
  const zone = await store!.post('/retail/zones', { name: 'Kimihurura', fee: '1500', slots: 'Morning, Afternoon' });
  state.zoneId = zone.id;
  const customer = (await sql(`select slug, party_id from ecommerce.customers order by created_at limit 1`))[0]!;
  state.customerSlug = customer.slug;
  await party('customer', customer.party_id!);
  state.supplierId = (await sql(`select id from ecommerce.suppliers limit 1`))[0]!.id;
  await ceo!.post('/locations', { name: 'Shop floor', kind: 'shop' });
  state.mainLocation = (await sql(`select l.name from stock.stock_levels s join locations.locations l on l.id = s.location_id order by s.on_hand desc limit 1`))[0]!.name;

  writeFileSync(process.env.E2E_STATE!, JSON.stringify(state, null, 2));
  await app.close();
});
