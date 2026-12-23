import { createHash } from 'node:crypto';
import type { INestApplication } from '@nestjs/common';
import request from 'supertest';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import { DataRequestsService } from '../src/parties/data-requests.service.js';
import { CompanyContext } from '../src/shared/tenancy.js';
import { createFixture, emailOf } from './fixtures.js';
import { boot, Client, PASSWORD, sql } from './harness.js';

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
});
