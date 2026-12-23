/** Plan §13 rental flows 2, 3 and 5-13. Needs `pnpm db:up`. */
import type { INestApplication, Type } from '@nestjs/common';
import { PaymentsService } from '../src/payments/payments.service.js';
import { AccountContext } from '../src/parties/account/account.context.js';
import { PortalService } from '../src/real-estate/rentals/portal.service.js';
import { TxService } from '../src/database/tx.service.js';
import { moveRentalRecords } from '../src/real-estate/rentals/move-records.js';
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

  const newUnit = async (label: string) => {
    await manager.post(`/properties/${propertyId}/units`, [{ label, type: '2-bed', floor: 1, sizeSqm: 60, rent: '400000' }]);
    return (await sql(`select id from real_estate.units where label = $1`, [label]))[0]!.id!;
  };

  it('flow 5: the escalation notice goes out ahead of the anniversary, then the new rent applies', async () => {
    const tenant = await manager.post('/tenants', { name: 'Eric Mugabo', kind: 'person', phone: '+250788555010' });
    const lease = await manager.post('/leases', {
      unitId: await newUnit('B-05'), tenantId: tenant.id, start: today, months: 24, rent: '400000', deposit: '400000', frequency: 'monthly', dueDay: 5,
      terms: { escalation: { type: 'percent', value: 10, noticeDays: 60 }, extras: [{ name: 'Parking', monthly: 20000 }] },
    });
    const id = lease.lease.id as string;
    // Eleven months on: the anniversary is inside the notice period.
    await sql(`update real_estate.leases set "start" = "start" - 335 where id = $1`, [id]);
    await manager.post('/real-estate/jobs/run');
    expect((await manager.get(`/rentals/notices?leaseId=${id}`)).items[0]).toMatchObject({ type: 'rent-change', status: 'sent' });
    expect((await sql(`select rent from real_estate.leases where id = $1`, [id]))[0]!.rent).toBe('400000');
    // The anniversary arrives.
    await sql(`update real_estate.leases set "start" = "start" - 40 where id = $1`, [id]);
    await manager.post('/real-estate/jobs/run');
    expect((await sql(`select rent from real_estate.leases where id = $1`, [id]))[0]!.rent).toBe('440000');
  });

  it('flow 7: a due preventive schedule becomes a repair request and moves on', async () => {
    const schedule = await manager.post('/rentals/preventive', { propertyId, title: 'Service the water pump', everyMonths: 3, nextDue: today });
    await manager.post('/real-estate/jobs/run');
    const made = await sql(`select ref from real_estate.maintenance_tickets where title = 'Service the water pump'`);
    expect(made).toHaveLength(1);
    expect((await manager.get(`/rentals/preventive/${schedule.id}`)).dueOn > today).toBe(true);
    await manager.post(`/maintenance/${made[0]!.ref}/close`, { cost: '0', chargeTo: 'pec' });
  });

  it('flow 8: an inspection is completed and its findings become repair requests', async () => {
    const inspection = await manager.post('/rentals/inspections', { unitId: await newUnit('B-08'), type: 'periodic', date: today });
    await manager.post(`/rentals/inspections/${inspection.id}/complete`, { score: 3, findings: 'Broken window latch' });
    expect(await sql(`select 1 from real_estate.maintenance_tickets where title = 'Broken window latch'`)).toHaveLength(1);
  });

  it('flow 10: the landlord approves the statement and the payout is approved and paid', async () => {
    const period = today.slice(0, 7);
    const landlord = (await sql(`select l.id, l.slug from real_estate.landlords l join real_estate.properties p on p.landlord_id = l.id where p.id = $1`, [propertyId]))[0]!;
    const statements = (await as(landlordParty, (p) => p.landlord('statements'))) as { id: string }[];
    expect(statements.map((s) => s.id)).toContain(period);
    await as(landlordParty, (p) => p.landlordAct('statements', period, 'approve', {}));
    const { payout, route } = await manager.post(`/landlords/${landlord.slug}/payouts`, { period, method: 'bank' });
    if (payout.status !== 'approved') {
      const approver: Record<string, Client> = { 'department-manager': manager, 'finance-manager': finance, ceo: await Client.signIn(app, emailOf('ceo')) };
      const [approval] = await sql(`select id from operations.approvals where subject_id = $1 and status = 'pending'`, [payout.id]);
      for (const role of route as string[]) await approver[role]!.post(`/approvals/${approval!.id}/approve`);
    }
    await finance.post(`/payouts/${payout.ref}/pay`, {});
    expect((await sql(`select status from real_estate.payouts where id = $1`, [payout.id]))[0]!.status).toBe('paid');
    const tax = await manager.get(`/real-estate/tax-summary/${landlord.id}?year=${today.slice(0, 4)}`);
    expect(BigInt(tax.income)).toBeGreaterThan(0n);
  });

  it('flow 11: an owner enquires, signs an agreement and gets a property', async () => {
    await visitor.post('/api/public/v1/leads/landlord', { name: 'Grace Ingabire', phone: '+250788555020', district: 'Gasabo', propertyType: 'House' });
    expect((await manager.get('/rentals/leads')).items.some((l: { name: string }) => l.name === 'Grace Ingabire')).toBe(true);
    const owner = await manager.post('/landlords', { name: 'Grace Ingabire', kind: 'person', phone: '+250788555020' });
    const agreement = await manager.post('/rentals/agreements', { landlordId: owner.id, feePct: 8, approvalLimit: '100000', start: today, end: addDays(today, 365) });
    await manager.post(`/rentals/agreements/${agreement.id}/sign`, { signedBy: 'Grace Ingabire' });
    await manager.post('/properties', { name: 'Ingabire House', type: 'houses', district: 'Gasabo', sector: 'Kimironko', street: 'KG 11 Ave', upi: '1/02/05/03/9911', landlordId: owner.id, units: [{ label: 'H-1', type: '2-bed', floor: 0, sizeSqm: 90, rent: '500000' }] });
    expect((await sql(`select commission_bps from real_estate.landlords where id = $1`, [owner.id]))[0]!.commission_bps).toBe(800);
    await manager.post(`/parties/${owner.partyId}/invite`);
    const cards = await manager.get('/properties/cards?sort=name&limit=1');
    expect(cards.total).toBeGreaterThan(1);
    const next = await manager.get(`/properties/cards?sort=name&limit=1&cursor=${cards.nextCursor}`);
    expect(next.items[0].property.id).not.toBe(cards.items[0].property.id);
  });

  it('flow 12: offer, due diligence, instalment, completion and the co-agent split', async () => {
    const deal = await manager.post('/deals', { title: 'House in Rebero', kind: 'house', location: 'Kicukiro', seller: 'A Seller', price: '50000000', commissionPct: 4 });
    await manager.post('/rentals/co-agents', { dealRef: deal.ref, name: 'Kigali Homes', sharePct: 25 });
    const offer = await manager.post('/rentals/offers', { dealRef: deal.ref, buyerName: 'Paul Kagabo', phone: '+250788555030', amount: '48000000' });
    await manager.post(`/rentals/offers/${offer.id}/accept`, { agreementDocument: 'Sale agreement' });
    const steps = (await manager.get(`/rentals/checklist?parentId=${offer.id}`)).items;
    expect(steps).toHaveLength(4);
    for (const step of steps) await manager.post(`/rentals/checklist/${step.id}/done`);
    const instalment = await manager.post('/rentals/instalments', { dealRef: deal.ref, amount: '48000000', dueOn: today });
    await manager.post(`/rentals/instalments/${instalment.id}/pay`, { method: 'bank' });
    await manager.post(`/deals/${deal.ref}/stage`, { stage: 'completed', titleTransferOn: today });
    const [bill] = await sql(`select net, ledger_code from finance.bills where supplier_name = 'Kigali Homes'`);
    expect(bill).toMatchObject({ net: '480000', ledger_code: '4010' });
  });

  it('flow 13: off-plan unit reserved, paid in instalments and handed over', async () => {
    const project = await manager.post('/rentals/projects', { name: 'Vision Heights', district: 'Gasabo' });
    const unit = await manager.post('/rentals/project-units', { projectId: project.id, label: 'A1', price: '30000000' });
    const reservation = await manager.post('/rentals/reservations', { projectUnitId: unit.id, name: 'Diane Mutesi', phone: '+250788555040', deposit: '10000000', instalments: 2 });
    expect((await manager.send('post', `/rentals/reservations/${reservation.id}/handover`, {}, { 'idempotency-key': 'early-handover' })).status).toBe(409);
    for (const due of (await manager.get(`/rentals/instalments?parentId=${reservation.id}`)).items) await manager.post(`/rentals/instalments/${due.id}/pay`, { method: 'bank' });
    expect((await manager.post(`/rentals/reservations/${reservation.id}/handover`)).status).toBe('handed-over');
  });

  it('keeps the split registers in their own tables and moves old rows there', async () => {
    const [meter] = await sql(`select id, utility, rate from real_estate.meters limit 1`);
    expect(meter).toMatchObject({ utility: 'water', rate: '1000' });
    await sql(
      `insert into real_estate.rental_records (id, company_id, kind, ref, status, unit_id, key, data)
       values (gen_random_uuid(), $1, 'meters', 'MT-OLD', 'active', $2, 'water|OLD', '{"type":"water","number":"OLD","rate":900}')`,
      [companyId, unitId],
    );
    await inCompany(() => get(TxService).withTx((tx) => moveRentalRecords(tx)));
    expect(await sql(`select 1 from real_estate.meters where ref = 'MT-OLD'`)).toHaveLength(1);
    expect(await sql(`select 1 from real_estate.rental_records where kind = 'meters'`)).toEqual([]);
  });
});
