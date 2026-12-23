import { randomUUID } from 'node:crypto';
import { RequestMethod, type INestApplication, type Type } from '@nestjs/common';
import { DiscoveryService, ModulesContainer } from '@nestjs/core';
import pg from 'pg';
import { seed } from '../src/database/seed/seed.js';
import { ACCESS } from '../src/shared/auth/decorators.js';
import { boot, Client, PASSWORD, sql, totp } from './harness.js';

// Needs `pnpm db:up`. The tests share one seeded company and run in order.
describe('PEC flows (e2e)', () => {
  let app: INestApplication;
  const who = {} as Record<'staff' | 'manager' | 'accountant' | 'finance' | 'ceo' | 'door' | 'store', Client>;
  let demo: string;
  let requisitionRef: string;
  let leaseRef: string;
  let orderRef: string;

  beforeAll(async () => {
    app = await boot();
    await seed(app, { email: 'owner@pec.rw', password: 'Owner-pass-2026' }, PASSWORD);
    const emails = {
      staff: 'claudine.ingabire',
      manager: 'jean.boscohabimana',
      accountant: 'jeanne.uwamahoro',
      finance: 'diane.kamanzi',
      ceo: 'patrick.nshuti',
      door: 'josiane.mutesi',
      store: 'olivier.mugenzi',
    } as const;
    for (const [key, name] of Object.entries(emails)) who[key as keyof typeof who] = await Client.signIn(app, `${name}@pec.rw`);
    demo = (await sql(`select id from platform.companies where slug = 'pec'`))[0]!.id!;
  });

  afterAll(() => app.close());

  const today = () => new Intl.DateTimeFormat('en-CA', { timeZone: 'Africa/Kigali' }).format(new Date());
  const balance = async (slug: string) => BigInt((await who.accountant.get('/accounts')).find((a: { slug: string }) => a.slug.startsWith(slug)).balance);

  /** Every entry balances, and so does the whole ledger. */
  async function expectBalancedLedger() {
    expect(await sql(`select entry_id from finance.journal_lines group by entry_id having sum(debit) <> sum(credit)`)).toEqual([]);
    const [total] = await sql(`select sum(debit) as dr, sum(credit) as cr from finance.journal_lines`);
    expect(total!.dr).toBe(total!.cr);
  }

  /** Net credit of VAT payable for one source document. */
  const vatOf = async (sourceId: string) =>
    BigInt(
      (
        await sql(
          `select coalesce(sum(l.credit - l.debit), 0) as v from finance.journal_lines l
             join finance.journal_entries e on e.id = l.entry_id join finance.ledger_accounts a on a.id = l.ledger_account_id
            where a.code = '2200' and e.source_id = $1`,
          [sourceId],
        )
      )[0]!.v!,
    );

  it('requisition: create, submit, approve, pay once', async () => {
    const created = await who.staff.post('/requisitions');
    requisitionRef = created.ref;
    await who.staff.patch(`/requisitions/${requisitionRef}`, {
      title: 'Roof repair',
      purpose: 'Leaking roof at Kacyiru Heights',
      category: '5200',
      items: [{ description: 'Repair works', qty: 1, unitPrice: '1500000' }],
      payee: { name: 'Kigali Roofing Ltd' },
      attachments: [1, 2, 3].map((n) => ({ id: `q${n}`, name: `quote ${n}.pdf`, sizeBytes: 10 })),
    });
    const { route } = await who.staff.post(`/requisitions/${requisitionRef}/submit`);
    expect(route[0]).toBe('department-manager');

    const approver = { 'department-manager': who.manager, 'finance-manager': who.finance, ceo: who.ceo } as Record<string, Client>;
    for (const role of route as string[]) {
      const { approvals } = await who.staff.get(`/requisitions/${requisitionRef}`);
      await approver[role]!.post(`/approvals/${approvals.id}/approve`);
    }
    expect((await who.staff.get(`/requisitions/${requisitionRef}`)).requisition.status).toBe('approved');

    const bk = (await who.accountant.get('/accounts')).find((a: { slug: string }) => a.slug === 'bk-main');
    const payment = { accountId: bk.id, method: 'bank', date: today(), reference: 'FT-E2E-1' };
    const before = await balance('bk-main');
    const key = randomUUID();
    const path = `/requisitions/${requisitionRef}/pay`;
    const first = await who.accountant.post(path, payment, key);
    const replay = await who.accountant.post(path, payment, key);
    expect(replay).toEqual(first);
    const other = await who.accountant.send('post', path, { ...payment, reference: 'FT-E2E-2' }, { 'idempotency-key': key });
    expect(other.status).toBe(409);
    expect(await balance('bk-main')).toBe(before - 1_500_000n);
    await expectBalancedLedger();
  });

  it('two payments racing one lease book the money once', async () => {
    const payable = await who.accountant.get('/leases/payable');
    const { lease } = payable.items[0];
    leaseRef = lease.ref;
    const owed = async () =>
      BigInt((await who.accountant.get('/leases/payable')).items.find((x: { lease: { ref: string } }) => x.lease.ref === leaseRef)?.owed ?? 0);
    const due = await owed();
    expect(due).toBeGreaterThan(0n);
    const paid = async () => BigInt((await sql(`select coalesce(sum(p.amount), 0) as v from real_estate.rent_payments p join real_estate.leases l on l.id = p.lease_id where l.ref = $1 and l.company_id = $2`, [leaseRef, demo]))[0]!.v!);
    const paidBefore = await paid();

    const results = await Promise.all(
      ['RACE-A', 'RACE-B'].map((reference) =>
        who.manager.send('post', `/leases/${leaseRef}/payments`, { amount: String(due), method: 'bank', reference }, { 'idempotency-key': randomUUID() }),
      ),
    );
    const statuses = results.map((r) => r.status).sort();
    expect(statuses[0]).toBeLessThan(300);
    expect([400, 409]).toContain(statuses[1]);
    expect((await paid()) - paidBefore).toBe(due);
    expect(await owed()).toBe(0n);
    await expectBalancedLedger();
  });

  it('box office: sell, then each ticket checks in once', async () => {
    const { events } = await who.door.get('/box-office/sellable');
    const { event, ticketTypes } = events.find((e: { event: { slug: string } }) => e.event.slug === 'kigali-jazz-night');
    const sale = await who.door.post(`/events/${event.slug}/orders`, {
      lines: [{ ticketTypeId: ticketTypes[0].id, qty: 2 }],
      buyerName: 'Walk In',
      method: 'momo',
      reference: 'MOMO-E2E-1',
    });
    expect(sale.tickets).toHaveLength(2);
    await who.door.post(`/events/${event.slug}/doors/open`);
    // Gate is the ticket type's own, if it has one.
    const gate = ticketTypes[0].gate ?? event.gates[0];
    const scan = { code: sale.tickets[0].qr, gate, deviceId: 'gate-1' };
    const first = await who.door.post(`/events/${event.slug}/check-ins`, scan);
    expect(first.verdict).toBe('valid');
    const second = await who.door.post(`/events/${event.slug}/check-ins`, { ...scan, deviceId: 'gate-2' });
    expect(second.verdict).toBe('already-used');
    expect(await sql(`select 1 from events.check_ins where ticket_id = $1`, [sale.tickets[0].id])).toHaveLength(1);
    await expectBalancedLedger();
  });

  it('shop order: stock down, VAT to 2200, refund only after approval', async () => {
    const sellable = async () => (await who.store.get('/orders/sellable')).items.find((i: { variant: { sku: string } }) => i.variant.sku === 'HK-WB-1L');
    const item = await sellable();
    const customer = (await who.store.get('/customers')).items[0].customer;
    const draft = await who.store.post('/orders');
    orderRef = draft.ref;
    await who.store.patch(`/orders/${orderRef}/draft`, { customerId: customer.id, lines: [{ variantId: item.variant.id, qty: 20 }], pickup: true });
    const placed = await who.store.post(`/orders/${orderRef}/place`, { mode: 'pay-now', payment: { method: 'momo', reference: 'MOMO-E2E-2' } });
    expect(placed.total).toBe('300000');
    expect((await sellable()).available).toBe(item.available - 20);
    expect(await vatOf(placed.order.id)).toBe(45_763n);

    await who.store.post(`/orders/${orderRef}/status`, { status: 'delivered' });
    const [line] = await sql(`select id from ecommerce.order_lines where order_id = $1`, [placed.order.id]);
    const ret = await who.store.post('/returns', { orderRef, lines: [{ orderLineId: line!.id, qty: 20 }], reason: 'changed-mind' });
    await who.store.post(`/returns/${ret.ref}/receive`);
    const before = await balance('mtn-momo');
    const done = await who.store.post(`/returns/${ret.ref}/complete`, {
      lines: [{ orderLineId: line!.id, condition: 'like-new', action: 'restock', refund: '300000' }],
      refundType: 'full',
      amount: '300000',
      method: 'momo',
      to: '+250788300101',
      refundDelivery: false,
    });
    expect(done.pending).toBe(true);
    expect(await balance('mtn-momo')).toBe(before);

    const [approval] = await sql(`select id from operations.approvals where subject_id = $1 and status = 'pending'`, [ret.id]);
    const steps = await sql(`select approver_role from operations.approval_steps where approval_id = $1 order by step`, [approval!.id]);
    const approver = { 'finance-manager': who.finance, ceo: who.ceo } as Record<string, Client>;
    for (const { approver_role } of steps) await approver[approver_role!]!.post(`/approvals/${approval!.id}/approve`);
    expect(await balance('mtn-momo')).toBe(before - 300_000n);
    expect((await sellable()).available).toBe(item.available);
    expect(await vatOf(ret.id)).toBe(-45_763n);
    await expectBalancedLedger();
  });

  it('a locked month refuses postings', async () => {
    // Before the books start, so no account needs reconciling.
    const period = '2025-11';
    await who.finance.post('/month-closes', { period });
    for (const task of ['petty-cash', 'accruals', 'inventory', 'vat-paye', 'review-pnl']) await who.finance.put(`/month-closes/${period}/tasks/${task}`, { done: true });
    expect((await who.finance.post(`/month-closes/${period}/lock`)).status).toBe('in-review');
    expect((await who.ceo.post(`/month-closes/${period}/lock`)).status).toBe('locked');

    const invoice = await who.accountant.post('/invoices', {
      customer: { name: 'Late Customer' },
      departmentId: 'admin',
      issueDate: `${period}-10`,
      dueDate: `${period}-20`,
      lines: [{ description: 'Back-dated work', quantity: 1, unitPrice: '10000' }],
    });
    const res = await who.accountant.send('post', `/invoices/${invoice.ref}/issue`, {}, { 'idempotency-key': randomUUID() });
    expect(res.status).toBe(409);
    expect(res.body.detail).toMatch(/closed|locked/i);
    expect(await sql(`select 1 from finance.journal_entries where date between $1 and $2`, [`${period}-01`, `${period}-30`])).toEqual([]);
  });

  it('the audit chain verifies after all of that', async () => {
    const result = await who.ceo.post('/audit-events/verify');
    expect(result).toMatchObject({ ok: true });
    expect(result.count).toBeGreaterThan(50);
  });

  it('a stale If-Match is a conflict', async () => {
    const { ref, version } = await who.staff.post('/requisitions');
    await who.staff.patch(`/requisitions/${ref}`, { title: 'First' }, { 'if-match': `"${version}"` });
    const stale = await who.staff.send('patch', `/requisitions/${ref}`, { title: 'Second' }, { 'if-match': `"${version}"` });
    expect(stale.status).toBe(409);
    expect((await who.staff.get(`/requisitions/${ref}`)).requisition.title).toBe('First');
  });

  it("another company sees none of the first company's records", async () => {
    const owner = await Client.signIn(app, 'owner@pec.rw', 'Owner-pass-2026');
    // The platform owner enrols 2-step before reaching /platform.
    const { uri } = await owner.post('/me/2fa/setup');
    await owner.post('/me/2fa/enable', { code: totp(uri) });
    await owner.get('/me');
    const company = await owner.post('/platform/companies', { name: 'Other Ltd', slug: 'other', tin: '999999999', owner: { name: 'Olive Other', email: 'olive@other.rw' } });
    // Stand in for the invite e-mail: same password as the demo users.
    await sql(
      `update identity.users set status = 'active', password_hash = (select password_hash from identity.users where email = 'jeanne.uwamahoro@pec.rw') where company_id = $1`,
      [company.id],
    );
    const stranger = await Client.signIn(app, 'olive@other.rw');

    for (const path of [`/requisitions/${requisitionRef}`, `/leases/${leaseRef}`, `/orders/${orderRef}`, '/events/kigali-jazz-night']) {
      expect([path, (await stranger.send('get', path)).status]).toEqual([path, 404]);
    }
    for (const path of ['/requisitions?scope=all', '/orders', '/invoices', '/transactions', '/users', '/audit-events']) {
      const text = JSON.stringify(await stranger.get(path));
      expect([path, text.includes(demo), /pec\.rw|Roof repair/.test(text)]).toEqual([path, false, false]);
    }
    expect(await stranger.get('/accounts')).toEqual([]);

    // And below the application: the tenant role only ever sees its own rows.
    const db = new pg.Client({ connectionString: process.env.DATABASE_URL });
    await db.connect();
    await db.query('begin');
    await db.query(`set local role pec_app`);
    await db.query(`select set_config('app.company_id', $1, true)`, [company.id]);
    const { rows } = await db.query('select count(*) as n from finance.journal_entries');
    await db.end();
    expect(rows[0].n).toBe('0');
  });

  /** Every mapped route, read from the running app. */
  function routes() {
    const discovery = new DiscoveryService(app.get(ModulesContainer, { strict: false }));
    return discovery.getControllers().flatMap(({ metatype }) => {
      const type = metatype as Type;
      const base = String(Reflect.getMetadata('path', type) ?? '');
      return Object.getOwnPropertyNames(type.prototype).flatMap((name) => {
        const handler = type.prototype[name] as object;
        if (name === 'constructor' || typeof handler !== 'function') return [];
        const path = Reflect.getMetadata('path', handler) as string | undefined;
        if (path === undefined) return [];
        const url = `/${base}/${path}`.replace(/\/+/g, '/').replace(/(.)\/$/, '$1');
        const access = (Reflect.getMetadata(ACCESS, handler) ?? Reflect.getMetadata(ACCESS, type)) as { kind: string } | undefined;
        return [
          {
            method: RequestMethod[Reflect.getMetadata('method', handler) as RequestMethod].toLowerCase() as 'get',
            url,
            filled: url.replace(/:period/g, '2026-11').replace(/:(id|userId|taskId|incomeId)\b/g, '00000000-0000-4000-8000-000000000000').replace(/:\w+/g, 'missing-record'),
            access,
          },
        ];
      });
    });
  }

  it('authz matrix: nothing but @Public answers a stranger', async () => {
    const all = routes();
    expect(all.length).toBeGreaterThan(200);
    const anonymous = new Client(app);
    const open: string[] = [];
    for (const r of all) {
      expect(r.access, `${r.method} ${r.url} declares no access`).toBeDefined();
      if (r.access!.kind === 'public') continue;
      const res = await anonymous.send(r.method, r.filled, r.method === 'get' ? undefined : {});
      if (res.status !== 401 && res.status !== 403) open.push(`${r.method} ${r.url} → ${res.status}`);
    }
    expect(open).toEqual([]);
  });

  it('authz matrix: no role gets a server error from any route', async () => {
    const clients = {
      door: await Client.signIn(app, 'kevin.rukundo@pec.rw'),
      auditor: await Client.signIn(app, 'mutoni.sandrine@pec.rw'),
      staff: who.staff,
      manager: who.manager,
      accountant: who.accountant,
      finance: who.finance,
      ceo: who.ceo,
    };
    const errors: string[] = [];
    // Writes with an empty body for the low-privilege roles only; reads for everyone.
    const writers = new Set(['door', 'auditor', 'staff']);
    for (const [role, client] of Object.entries(clients)) {
      for (const r of routes()) {
        if (r.access?.kind === 'public' || r.url.startsWith('/me') || (r.method !== 'get' && !writers.has(role))) continue;
        // Server-sent events never end.
        if (r.url === '/events/stream') continue;
        const res = await client.send(r.method, r.filled, r.method === 'get' ? undefined : {}, { 'idempotency-key': randomUUID() });
        // 503 is the deliberate answer for an outside provider being down.
        if (res.status >= 500) errors.push(`${role} ${r.method} ${r.url} → ${res.status}`);
      }
    }
    expect(errors).toEqual([]);
  }, 240_000);
});
