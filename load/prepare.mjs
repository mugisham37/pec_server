// Prepares a disposable load company through the API (there is no seed). Needs a fresh database with only the
// platform owner (`pnpm db:owner`), a running API and worker, and their log files: invite links are read from
// the development mail log.
//   OWNER_EMAIL=... OWNER_PASSWORD=... LOAD_PASSWORD=... node load/prepare.mjs api.log worker.log
import { createHmac, randomUUID } from 'node:crypto';
import { readFile } from 'node:fs/promises';

const BASE = process.env.BASE_URL ?? 'http://localhost:4000';
const ORIGIN = process.env.APP_ORIGIN ?? 'http://localhost:3000';
const { OWNER_EMAIL, OWNER_PASSWORD, LOAD_PASSWORD } = process.env;
const logs = process.argv.slice(2);
if (!OWNER_EMAIL || !OWNER_PASSWORD || !LOAD_PASSWORD || !logs.length) throw new Error('Set OWNER_EMAIL, OWNER_PASSWORD, LOAD_PASSWORD and pass the API and worker log files.');

function client() {
  const cookies = new Map();
  return async (method, path, body) => {
    const headers = { origin: ORIGIN, 'content-type': 'application/json', 'idempotency-key': randomUUID() };
    if (cookies.size) headers.cookie = [...cookies].map(([k, v]) => `${k}=${v}`).join('; ');
    if (cookies.has('pec_csrf')) headers['x-csrf-token'] = cookies.get('pec_csrf');
    const res = await fetch(`${BASE}/api${path}`, { method, headers, body: body && JSON.stringify(body) });
    for (const line of res.headers.getSetCookie()) {
      const [pair] = line.split(';');
      cookies.set(pair.slice(0, pair.indexOf('=')), pair.slice(pair.indexOf('=') + 1));
    }
    const text = await res.text();
    if (!res.ok) throw new Error(`${method} ${path} -> ${res.status} ${text}`);
    return text ? JSON.parse(text) : null;
  };
}

function totp(uri) {
  const bits = [...new URL(uri).searchParams.get('secret')].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const counter = Buffer.alloc(8);
  counter.writeBigUInt64BE(BigInt(Math.floor(Date.now() / 30_000)));
  const h = createHmac('sha1', Buffer.from(bits.match(/.{8}/g).map((b) => parseInt(b, 2)))).update(counter).digest();
  return String((h.readUInt32BE(h.at(-1) & 15) & 0x7fffffff) % 1_000_000).padStart(6, '0');
}

/** The newest invite link mailed to `email`. Mail is sent by the worker for company users, so wait for it. */
async function inviteToken(email) {
  for (let i = 0; i < 60; i++) {
    for (const file of logs) {
      const text = await readFile(file, 'utf8');
      const at = text.lastIndexOf(`to ${email}`);
      const token = at >= 0 && /\/invite\/([\w-]+)/.exec(text.slice(at))?.[1];
      if (token) return token;
    }
    await new Promise((r) => setTimeout(r, 500));
  }
  throw new Error(`No invite link for ${email} in the logs.`);
}

async function join(email) {
  const call = client();
  await call('POST', `/v1/auth/invites/${await inviteToken(email)}/accept`, { password: LOAD_PASSWORD });
  return call;
}

const owner = client();
await owner('POST', '/v1/auth/sign-in', { email: OWNER_EMAIL, password: OWNER_PASSWORD });
const setup = await owner('POST', '/v1/me/2fa/setup', {});
await owner('POST', '/v1/me/2fa/enable', { code: totp(setup.uri ?? setup.otpauthUrl) });
await owner('GET', '/v1/me');

const run = Date.now().toString(36);
const mail = (name) => `${name}-${run}@load.test`;
const company = await owner('POST', '/platform/v1/companies', { name: `Load ${run}`, slug: `load-${run}`, tin: '108220331', owner: { name: 'Load Chief', email: mail('ceo') } });
await join(mail('ceo'));
// A support session that may write, so the CEO needs no 2-step enrolment of their own.
await owner('POST', '/platform/v1/impersonation', { companyId: company.id, reason: 'Preparing the load test company', readOnly: false });
await owner('GET', '/v1/me');

const accountantCall = async () => join(mail('accountant'));
for (const [name, role, department] of [['accountant', 'accountant'], ['manager', 'department-manager', 'real-estate']]) {
  await owner('POST', '/v1/users/invites', { name: `Load ${name}`, email: mail(name), role, ...(department && { department }) });
}
const today = new Date(Date.now() + 2 * 3_600_000).toISOString().slice(0, 10);
const start = `${new Date(Date.parse(today) - 70 * 86_400_000).toISOString().slice(0, 7)}-01`;
const account = await owner('POST', '/v1/accounts', { name: 'Load Bank', kind: 'bank', institution: 'Bank of Kigali', numberMasked: '••0001', openingBalance: '10000000', openingDate: start });
await accountantCall();
const manager = await join(mail('manager'));
await manager('GET', '/v1/me');

const landlord = await manager('POST', '/v1/landlords', { name: 'Load Landlord', kind: 'person' });
const units = Array.from({ length: 5 }, (_, i) => ({ label: `L-0${i + 1}`, type: '2-bed', floor: 0, sizeSqm: 60, rent: '350000' }));
const property = await manager('POST', '/v1/properties', { name: `Load House ${run}`, type: 'apartments', landlordId: landlord.id, district: 'Gasabo', sector: 'Kacyiru', street: 'KG 7 Ave', upi: '1/02/01/01/1200', units });
const full = property.units ? property : await manager('GET', `/v1/properties/${property.slug ?? property.id}`);
for (const [i, unit] of full.units.entries()) {
  const tenant = await manager('POST', '/v1/tenants', { name: `Load Tenant ${i + 1}`, kind: 'person' });
  await manager('POST', '/v1/leases', { unitId: unit.id, tenantId: tenant.id, start, months: 12, rent: '350000', frequency: 'monthly', deposit: '0', dueDay: 5 });
}

console.log(JSON.stringify({ LOAD_EMAIL: mail('accountant'), LOAD_MANAGER_EMAIL: mail('manager'), LOAD_ACCOUNT_ID: account.id, companyId: company.id }));
