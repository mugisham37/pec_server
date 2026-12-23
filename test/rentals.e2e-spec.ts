/** Plan §13 flows 2 (viewing to lease), 3 (monthly billing), 6 (maintenance) and 9 (move-out). Needs `pnpm db:up`. */
import type { INestApplication, Type } from '@nestjs/common';
import { PaymentsService } from '../src/payments/payments.service.js';
import { AccountContext } from '../src/parties/account/account.context.js';
import { PortalService } from '../src/real-estate/rentals/portal.service.js';
import { addDays } from '../src/domain/dates.js';
import { CompanyContext } from '../src/shared/tenancy.js';
import { createFixture, emailOf } from './fixtures.js';
import { boot, Client, PASSWORD, sql } from './harness.js';

describe('Rentals flows (e2e)', () => {
  let app: INestApplication;
  let manager: Client;
  let finance: Client;
  let visitor: Client;
  let companyId: string;
  let unitId: string;
  let propertyId: string;
  let tenantParty: string;
  let landlordParty: string;
  let contractorParty: string;
  let leaseId: string;
  let leaseRef: string;

  const today = new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kigali' }).format(new Date());
  const get = <T>(type: Type<T>) => app.get<T>(type, { strict: false });
  const inCompany = <T>(fn: () => Promise<T>) => CompanyContext.run({ companyId }, fn);
  /** The account side, as that party. */
  const as = <T>(partyId: string, fn: (portal: PortalService) => Promise<T>) => inCompany(() => AccountContext.run({ companyId, partyId }, () => fn(get(PortalService))));
  /** The provider says the money arrived. */
  const paid = (intentId: string) =>
    inCompany(async () => {
      await get(PaymentsService).start(intentId);
      await get(PaymentsService).markSucceeded(intentId);
    });
  const payRent = async () => {
    for (let i = 0; i < 10; i++) {
      const [due] = (await as(tenantParty, (p) => p.tenant('rent'))) as { id: string }[];
      if (!due) return;
      const { paymentId } = (await as(tenantParty, (p) => p.tenantAct('rent', due.id, 'pay', { method: 'momo' })))!;
      await inCompany(() => get(PaymentsService).markSucceeded(paymentId));
    }
  };

  beforeAll(async () => {
    app = await boot();
    await createFixture(app, { email: 'owner@pec.rw', password: 'Owner-pass-2026' }, PASSWORD);
    manager = await Client.signIn(app, emailOf('manager'));
    finance = await Client.signIn(app, emailOf('finance'));
    visitor = new Client(app);
    companyId = (await sql(`select id from platform.companies where slug = 'pec'`))[0]!.id!;
    propertyId = (await sql(`select id from real_estate.properties limit 1`))[0]!.id!;
    landlordParty = (await sql(`select party_id from real_estate.landlords limit 1`))[0]!.party_id!;
    await manager.post(`/properties/${propertyId}/units`, [{ label: 'B-01', type: '2-bed', floor: 1, sizeSqm: 60, rent: '400000' }]);
    unitId = (await sql(`select id from real_estate.units where label = 'B-01'`))[0]!.id!;
  });

  afterAll(() => app.close());

  afterEach(async () => {
    expect(await sql(`select entry_id from finance.journal_lines group by entry_id having sum(debit) <> sum(credit)`)).toEqual([]);
  });

  it('flow 2: listing, viewing, application, holding deposit, signed lease, move-in', async () => {
    const listing = await manager.post('/rentals/listings', { unitId, title: 'Two bedrooms in Kacyiru', bedrooms: 2 });
    await manager.post(`/rentals/listings/${listing.id}/publish`);
    const found = await visitor.get('/api/public/v1/listings?kind=rent');
    expect(found.items.map((l: { unitId: string }) => l.unitId)).toContain(unitId);

    const [slot] = await visitor.get(`/api/public/v1/units/${unitId}/viewing-slots`);
    const who = { name: 'Aline Uwase', phone: '+250788555001', email: '' };
    await visitor.post(`/api/public/v1/units/${unitId}/viewings`, { slotId: slot.id, ...who });
    const { ref } = await visitor.post(`/api/public/v1/units/${unitId}/applications`, {
      ...who, nationalId: '1199080012345678', moveIn: today, employer: 'BK', monthlyIncome: '1500000', referenceName: 'Jean', referencePhone: '+250788555002', consent: true,
    });

    await manager.post(`/rentals/applications/${ref}/screen`, { idVerified: 'yes', incomeVerified: 'yes', referencesChecked: 'yes' });
    const approved = await manager.post(`/rentals/applications/${ref}/approve`, {});
    tenantParty = approved.partyId;
    await paid(approved.paymentId);
    expect((await visitor.get(`/api/public/v1/applications/${ref}`)).status).toBe('deposit-paid');

    const leased = await manager.post(`/rentals/applications/${ref}/lease`, { start: today, months: 12, rent: '400000', deposit: '800000', dueDay: 28 });
    ({ leaseId, leaseRef } = leased);
    const { documentId } = await manager.post(`/leases/${leaseRef}/send-for-signature`);
    await as(tenantParty, (p) => p.tenantAct('lease', leaseId, 'sign', { name: 'Aline Uwase' }));
    const staff = (await sql(`select id from templates.signatures where document_id = $1 and party_id is null`, [documentId]))[0]!.id!;
    await manager.post(`/signatures/${staff}/sign`, { method: 'typed', name: 'PEC Ltd' });
    expect((await manager.post(`/leases/${leaseRef}/activate`)).status).toBe('active');

    await payRent();
    const report = await manager.post('/rentals/condition-reports', { leaseId, type: 'move-in', rooms: 'Kitchen: good\nBedroom: good', keys: 2 });
    await manager.post(`/rentals/condition-reports/${report.id}/sign`, { tenantName: 'Aline Uwase' });
  });

  it('flow 3: service charge and utility join the rent on one statement and are paid', async () => {
    const pool = await manager.post('/rentals/charge-pools', { propertyId, name: 'Security and cleaning', monthly: '60000', split: 'equal' });
    await manager.post(`/rentals/charge-pools/${pool.id}/bill`);
    expect((await manager.send('post', `/rentals/charge-pools/${pool.id}/bill`, {}, { 'idempotency-key': 'bill-again' })).status).toBe(409);
    const meter = await manager.post('/rentals/meters', { unitId, type: 'water', number: 'W-1', rate: 1000, initial: 10 });
    await manager.post('/rentals/readings', { meterId: meter.id, value: 15 });

    const statement = await manager.get(`/real-estate/statements/${leaseId}`);
    expect(statement.totals).toEqual({ 'service-charge': '30000', utility: '5000' });
    await payRent();
    expect((await manager.get(`/real-estate/statements/${leaseId}`)).total).toBe('0');
  });

  it('flow 6: tenant request, quote, landlord approval, work, sign-off, bill', async () => {
    await manager.post('/rentals/agreements', { landlordId: (await sql(`select id from real_estate.landlords limit 1`))[0]!.id, feePct: 10, approvalLimit: '50000', start: today, end: addDays(today, 365) })
      .then((a) => manager.post(`/rentals/agreements/${a.id}/sign`, { signedBy: 'Test Landlord' }));
    const request = (await as(tenantParty, (p) => p.tenantCreate('maintenance', { title: 'Kitchen tap leaks', priority: 'urgent' }))) as { id: string; ref: string };
    const contractor = await manager.post('/rentals/contractors', { name: 'Fundi Ltd', phone: '+250788555003', trades: 'plumbing' });
    contractorParty = contractor.partyId;
    const quote = await manager.post('/rentals/quotes', { ticketRef: request.ref, contractorId: contractor.id, amount: '80000' });
    expect((await manager.post(`/rentals/quotes/${quote.id}/accept`)).status).toBe('awaiting-landlord');

    const [approval] = (await as(landlordParty, (p) => p.landlord('approvals'))) as { id: string }[];
    await as(landlordParty, (p) => p.landlordAct('approvals', approval!.id, 'approve', {}));
    const [order] = (await as(contractorParty, (p) => p.contractor('work-orders'))) as { id: string }[];
    await as(contractorParty, (p) => p.contractorAct('work-orders', order!.id, 'done', { notes: 'Replaced the washer' }));
    await as(tenantParty, (p) => p.tenantAct('maintenance', request.id, 'sign-off', {}));
    await manager.post(`/rentals/work-orders/${order!.id}/bill`, { cost: '80000', chargeTo: 'landlord' });
    expect((await sql(`select status from real_estate.maintenance_tickets where id = $1`, [request.id]))[0]!.status).toBe('done');
  });

  it('flow 9: notice, exit inspection, settlement, refund', async () => {
    await as(tenantParty, (p) => p.tenantCreate('move-out', { moveOutDate: addDays(today, 35), reason: 'Relocating' }));
    const notice = (await manager.get(`/rentals/move-outs?leaseId=${leaseId}`)).items[0];
    await manager.post(`/rentals/move-outs/${notice.id}/acknowledge`);
    await manager.post('/rentals/condition-reports', { leaseId, type: 'move-out', rooms: 'Kitchen: scratched worktop' });
    // The notice month may still owe rent; settle it from the account first.
    await payRent();

    const settlement = await manager.post('/rentals/settlements', { leaseId, deductions: 'Worktop: 100000' });
    expect(settlement).toMatchObject({ held: '800000', refund: '700000' });
    await manager.post(`/rentals/settlements/${settlement.id}/submit`);
    await finance.post(`/rentals/settlements/${settlement.id}/approve`);
    await finance.post(`/rentals/settlements/${settlement.id}/pay`, { method: 'bank', reference: 'FT-DS-1' });
    expect((await manager.get(`/rentals/settlements/${settlement.id}`)).status).toBe('paid');
  });
});
