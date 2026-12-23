import { createHash, randomUUID } from 'node:crypto';
import type { INestApplication, Type } from '@nestjs/common';
import { S3Disk } from '@nestjs/storage';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { CommsProviders } from '../src/comms/comms.providers.js';
import { DataRequestsService } from '../src/parties/data-requests.service.js';
import { PaymentsService } from '../src/payments/payments.service.js';
import { PdfService } from '../src/shared/pdf/pdf.service.js';
import { CompanyContext } from '../src/shared/tenancy.js';
import { createFixture, emailOf } from './fixtures.js';
import { boot, Client, PASSWORD, sql, totp } from './harness.js';

/** A customer signed in to the outside account through their invitation. */
async function accountOf(
  app: INestApplication,
  staff: Client,
  partyId: string,
) {
  await staff.post(`/parties/${partyId}/invite`);
  // The link goes out by SMS; give the newest invite a token the test knows.
  const token = `invite-${partyId}`;
  await sql(
    `update identity.otp_codes set code_hash = $1 where party_id = $2 and purpose = 'invite'`,
    [createHash('sha256').update(token).digest('hex'), partyId],
  );
  const server = app.getHttpServer();
  const signed = await request(server)
    .post('/api/account/v1/auth/verify-code')
    .send({ token })
    .expect(200);
  const cookies = [signed.headers['set-cookie'] ?? []]
    .flat()
    .map((c) => c.split(';')[0]!);
  const csrf = cookies
    .find((c) => c.startsWith('pec_account_csrf='))!
    .split('=')[1]!;
  const headers = { cookie: cookies.join('; '), 'x-csrf-token': csrf };
  return {
    get: async (path: string) =>
      (
        await request(server)
          .get(`/api/account/v1${path}`)
          .set(headers)
          .expect(200)
      ).body,
    post: async (path: string, body: object) => {
      const res = await request(server)
        .post(`/api/account/v1${path}`)
        .set(headers)
        .send(body);
      if (res.status >= 300)
        throw new Error(`POST ${path} → ${res.status} ${res.text}`);
      return res.body;
    },
    put: async (path: string, body: object) => {
      await request(server).put(`/api/account/v1${path}`).set(headers).send(body).expect(204);
    },
  };
}

describe('shared platform flows (34-36) and payroll', () => {
  let app: INestApplication;
  let ceo: Client;
  let finance: Client;
  let partyId: string;

  beforeAll(async () => {
    app = await boot();
    await createFixture(
      app,
      { email: 'owner@pec.rw', password: 'Owner-pass-2026' },
      PASSWORD,
    );
    ceo = await Client.signIn(app, emailOf('ceo'));
    finance = await Client.signIn(app, emailOf('finance'));
  });

  afterAll(() => app.close());

  it('34: onboards a person, spots the duplicate, merges it and shows one history', async () => {
    const first = await ceo.post('/parties', {
      name: 'Aline Uwase',
      phone: '+250788555001',
      roles: ['customer'],
      consents: [{ channel: 'sms', granted: true }],
    });
    partyId = first.id;
    const second = await ceo.post('/parties', {
      name: 'A. Uwase',
      phone: '+250788555001',
      roles: ['tenant'],
    });
    expect(second.duplicates.map((d: { id: string }) => d.id)).toContain(
      partyId,
    );
    expect((await ceo.get('/parties/duplicates')).items).toHaveLength(1);
    await ceo.post('/parties/merge', {
      survivorId: partyId,
      duplicateId: second.id,
      reason: 'Same phone',
    });
    expect((await ceo.get('/parties/duplicates')).items).toHaveLength(0);
    await ceo.get(`/parties/${partyId}/timeline`);
  });

  it('35: a ticket is opened, answered, closed and rated from the account', async () => {
    const me = await accountOf(app, ceo, partyId);
    const profile = await me.get('/profile');
    expect(profile.consents).toContainEqual(
      expect.objectContaining({ channel: 'sms', granted: true }),
    );
    await me.get('/urgent');
    const ticket = await me.post('/support-tickets', {
      subject: 'Wrong amount',
      body: 'I was charged twice.',
    });
    await ceo.post(`/support-tickets/${ticket.id}/reply`, {
      body: 'We refunded it.',
    });
    await ceo.post(`/support-tickets/${ticket.id}/status`, { status: 'done' });
    const seen = await me.get(`/support-tickets/${ticket.id}`);
    expect(seen.replies).toHaveLength(1);
    expect(seen.actions).toContain('rate');
    await me.post(`/support-tickets/${ticket.id}/rate`, { rating: '5' });
    expect(
      (await me.get(`/support-tickets/${ticket.id}`)).actions,
    ).not.toContain('rate');
  });

  it('keeps the registers in step when a person edits their profile', async () => {
    await ceo.post('/customers', { name: 'Eric Habimana', phone: '0788555002' });
    const [{ party_id }] = (await sql(`select party_id from ecommerce.customers where name = 'Eric Habimana'`)) as { party_id: string }[];
    const me = await accountOf(app, ceo, party_id);
    await me.post('/profile', { name: 'Eric H. Habimana', language: 'en' });
    const rows = (await sql(`select name from ecommerce.customers where party_id = $1`, [party_id])) as { name: string }[];
    expect(rows[0]!.name).toBe('Eric H. Habimana');
  });

  it('serves the per-screen reads and the paged lists', async () => {
    for (const screen of ['home', 'inbox', 'requisition', 'rules']) expect((await ceo.get(`/approvals/context?screen=${screen}`)).users.length).toBeGreaterThan(0);
    const users = await ceo.get('/users?limit=1&department=all,events&role=ceo,system-admin');
    expect(users.items).toHaveLength(1);
    expect(users.counts.length).toBeGreaterThan(0);
    await ceo.get('/tax-returns?limit=5&year=2026&type=paye,rssb&q=TAX&dueWithin=30');
  });

  it('36: a data export needs a second person, then the job produces the file', async () => {
    const raised = await finance.post(`/parties/${partyId}/data-requests`, {
      kind: 'export',
      reason: 'Asked by email',
    });
    await ceo.post(`/parties/data-requests/${raised.id}/decide`, {
      approve: true,
    });
    const [{ company_id }] = (await sql(
      `select company_id from identity.data_requests where id = $1`,
      [raised.id],
    )) as [{ company_id: string }];
    // The API process has no worker: run the queued job here.
    await CompanyContext.run({ companyId: company_id }, () =>
      app.get(DataRequestsService, { strict: false }).run(raised.id),
    );
    const file = await ceo.get(`/parties/data-requests/${raised.id}/download`);
    expect(JSON.stringify(file)).toContain('Aline Uwase');
  });

  it('payroll: approval by another person, a balanced journal and net pay owed', async () => {
    const now = new Date();
    const period = new Date(
      Date.UTC(now.getUTCFullYear(), now.getUTCMonth() - 1, 1),
    )
      .toISOString()
      .slice(0, 7);
    const [staff] = await sql(
      `select id from identity.users where email = $1`,
      [emailOf('staff')],
    );
    await finance.post(`/payroll/${period}/lines`, {
      lines: [{ userId: staff!.id, basic: '500000', allowances: '50000' }],
    });
    await expect(finance.post(`/payroll/${period}/post`)).rejects.toThrow(
      /409/,
    );
    await finance.post(`/payroll/${period}/submit`, {});
    await expect(
      finance.post(`/payroll/${period}/decide`, { approve: true }),
    ).rejects.toThrow(/403/);
    await ceo.post(`/payroll/${period}/decide`, { approve: true });
    await finance.post(`/payroll/${period}/post`);
    const lines = await sql(
      `select a.code, l.debit, l.credit from finance.journal_lines l
       join finance.journal_entries e on e.id = l.entry_id join finance.ledger_accounts a on a.id = l.ledger_account_id
       where e.memo = $1`,
      [`Payroll ${period}`],
    );
    const total = (side: 'debit' | 'credit') =>
      lines.reduce((sum, l) => sum + BigInt(l[side]!), 0n);
    expect(total('debit')).toBe(total('credit'));
    expect(total('debit')).toBeGreaterThan(550_000n);
    expect(lines.map((l) => l.code)).toEqual(
      expect.arrayContaining(['2100', '2400', '2700', '5410']),
    );
    await expect(finance.post(`/payroll/${period}/post`)).rejects.toThrow(
      /409/,
    );
  });

  const inCompany = async <T>(fn: () => Promise<T>) => {
    const [{ id }] = (await sql(`select id from platform.companies limit 1`)) as [{ id: string }];
    return CompanyContext.run({ companyId: id }, fn);
  };
  const service = <T>(type: Type<T>) => app.get<T>(type, { strict: false });
  /** The API process has no worker: send the queued provider call and ask what happened. */
  const runPayment = (intentId: string) =>
    inCompany(async () => {
      const [{ id }] = (await sql(`select id from finance.payment_attempts where intent_id = $1 order by id desc limit 1`, [intentId])) as [{ id: string }];
      await service(PaymentsService).send(intentId, id);
      // The simulator answers after five seconds.
      await new Promise((r) => setTimeout(r, 5_200));
      return service(PaymentsService).check(id);
    });

  it('a guest retries a failed payment from the order status page', async () => {
    const [{ id: variantId }] = (await sql(`select id from ecommerce.variants where sku = 'HK-WB-1L'`)) as [{ id: string }];
    const anonymous = async (path: string, body: object) => {
      const res = await new Client(app).send('post', `/api/public/v1/checkout${path}`, body, { 'idempotency-key': randomUUID() });
      if (res.status >= 300) throw new Error(`${path} → ${res.status} ${res.text}`);
      return res.body;
    };
    const cart = { lines: [{ type: 'variant', id: variantId, qty: 1 }], pickup: true };
    const { token } = await anonymous('/hold', cart);
    // The simulator refuses numbers ending in 0.
    const placed = await anonymous('/orders', { ...cart, token, method: 'momo', address: 'KG 1', buyer: { name: 'Retry Buyer', phone: '0788300990' } });
    expect(await runPayment(placed.intentId)).toBe('failed');
    const again = await anonymous(`/orders/${token}/retry`, { method: 'momo', phone: '0788300991' });
    expect(again.payment.status).toBe('pending');
    expect(await runPayment(placed.intentId)).toBe('succeeded');
  });

  it("pays an approved request to the payee's saved MoMo number", async () => {
    const who = { staff: await Client.signIn(app, emailOf('staff')), manager: await Client.signIn(app, emailOf('manager')) };
    const payee = await ceo.post('/parties', { name: 'Kigali Roofing Ltd', kind: 'company', roles: ['contractor'] });
    const saved = await ceo.post(`/parties/${payee.id}/payment-methods`, { kind: 'momo', number: '0788123451' });
    const { ref } = await who.staff.post('/requisitions');
    await who.staff.patch(`/requisitions/${ref}`, {
      title: 'Roof repair',
      purpose: 'Leaking roof at the Kacyiru building',
      category: '5200',
      items: [{ description: 'Repair works', qty: 1, unitPrice: '50000' }],
      payee: { name: payee.name },
      attachments: [1, 2, 3].map((n) => ({ id: `q${n}`, name: `quote ${n}.pdf`, sizeBytes: 10 })),
    });
    await who.staff.post(`/requisitions/${ref}/submit`);
    const approvers: Record<string, Client> = { 'department-manager': who.manager, 'finance-manager': finance, ceo };
    const { approvals } = await who.staff.get(`/requisitions/${ref}`);
    for (const step of approvals.steps as { approverRole: string }[]) await approvers[step.approverRole]!.post(`/approvals/${approvals.id}/approve`);
    expect((await who.staff.get(`/requisitions/${ref}`)).requisition.status).toBe('approved');
    const options = await finance.get(`/requisitions/${ref}/pay-methods`);
    expect(options.items).toContainEqual(expect.objectContaining({ id: saved.id, last4: '3451' }));
    await finance.post('/accounts', { name: 'MoMo wallet', kind: 'momo', institution: 'MTN', numberMasked: '••0002', openingDate: new Date().toISOString().slice(0, 10), openingBalance: '1000000' });
    const intent = await finance.post(`/requisitions/${ref}/pay-now`, { method: 'momo', methodId: saved.id });
    expect(intent.metadata.phone).toBe('+250788123451');
    expect(await runPayment(intent.id)).toBe('succeeded');
  });

  it('turns a rendered template into a PDF in storage', async () => {
    const template = await ceo.post('/document-templates', { kind: 'statement', name: 'Test statement', body: '<h1>Statement</h1><p>{{name}}</p>', variables: [{ name: 'name', required: true }] });
    const doc = await ceo.post(`/document-templates/${template.id}/render`, { data: { name: 'Aline' } });
    await inCompany(() => service(PdfService).convert(doc.id));
    const [row] = await sql(`select name, mime, storage_key from records.documents where id = $1`, [doc.id]);
    expect([row!.mime, row!.name!.endsWith('.pdf')]).toEqual(['application/pdf', true]);
    const disk = service(S3Disk);
    expect((await disk.getBuffer(row!.storage_key!)).subarray(0, 5).toString()).toBe('%PDF-');
  }, 60_000);

  it('sends each company through its own SMS provider', async () => {
    const [{ id: companyId }] = (await sql(`select id from platform.companies limit 1`)) as [{ id: string }];
    expect((await service(CommsProviders).for('sms', companyId)).name).toBe('simulator');
    const owner = await Client.signIn(app, 'owner@pec.rw', 'Owner-pass-2026');
    const { uri } = await owner.post('/me/2fa/setup');
    await owner.post('/me/2fa/enable', { code: totp(uri) });
    await owner.get('/me');
    await owner.put('/api/platform/v1/providers', { companyId, capability: 'sms', provider: 'pindo', mode: 'live', credentials: { token: 'test' } });
    expect((await service(CommsProviders).for('sms', companyId)).name).toBe('pindo');
  });

  it('lets a party set a password and sign in with it, without trusting a wrong one', async () => {
    const me = await accountOf(app, ceo, partyId);
    const web = () => request(app.getHttpServer());
    const anonymous = (password: string) => web().post('/api/account/v1/auth/password-sign-in').send({ phone: '+250788555001', password });
    await anonymous('a-long-password').expect(400);
    await me.put('/auth/password', { password: 'a-long-password' });
    await anonymous('not-the-password').expect(400);
    await anonymous('a-long-password').expect(200);
    expect((await me.get('/auth/security')).hasPassword).toBe(true);
  });
});
