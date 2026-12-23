import http from 'k6/http';
import crypto from 'k6/crypto';
import { fail } from 'k6';

export const BASE = __ENV.BASE_URL || 'http://localhost:4000';
const ORIGIN = __ENV.APP_ORIGIN || 'http://localhost:3000';
export const PASSWORD = __ENV.LOAD_PASSWORD;

/** Cookies are kept by hand: they are `Secure`, so k6's jar drops them over plain http. */
export function call(session, method, path, body, { kind = 'read', expect, key } = {}) {
  const headers = { 'content-type': 'application/json', origin: ORIGIN };
  const cookie = Object.entries(session).map(([k, v]) => `${k}=${v}`).join('; ');
  if (cookie) headers.cookie = cookie;
  if (session.pec_csrf) headers['x-csrf-token'] = session.pec_csrf;
  if (method !== 'GET') headers['idempotency-key'] = key || uuid();
  return {
    method,
    url: `${BASE}/api/v1${path}`,
    body: body === undefined ? null : JSON.stringify(body),
    params: {
      headers,
      jar: new http.CookieJar(),
      tags: { kind, name: `${method} ${path.replace(/(INV|LSE)[^/?]*|\d{4}-\d{2}/g, ':id')}` },
      ...(expect && { responseCallback: http.expectedStatuses(...expect) }),
    },
  };
}

export function send(session, method, path, body, options) {
  const r = call(session, method, path, body, options);
  const res = http.request(r.method, r.url, r.body, r.params);
  for (const [name, values] of Object.entries(res.cookies)) session[name] = values[0].value;
  return res;
}

export function ok(session, method, path, body, options) {
  const res = send(session, method, path, body, options);
  if (res.status >= 300) fail(`${method} ${path} -> ${res.status} ${res.body}`);
  return res.body ? res.json() : null;
}

/** Signs in the user named by env var `emailVar`; `mfa: true` also enrols 2-step verification (the user must not have it yet). */
export function signIn(emailVar = 'LOAD_EMAIL', { mfa = false } = {}) {
  const email = __ENV[emailVar];
  if (!email || !PASSWORD) fail(`Set ${emailVar} and LOAD_PASSWORD (-e ${emailVar}=... -e LOAD_PASSWORD=...).`);
  const session = {};
  const res = ok(session, 'POST', '/auth/sign-in', { email, password: PASSWORD });
  if (res.status !== 'ok') fail(`sign-in ${email}: ${res.status}`);
  if (mfa) {
    const setup = ok(session, 'POST', '/me/2fa/setup', {});
    ok(session, 'POST', '/me/2fa/enable', { code: totp(setup.uri || setup.otpauthUrl) });
    ok(session, 'GET', '/me');
  }
  return session;
}

function totp(uri) {
  const secret = /secret=([A-Z2-7]+)/.exec(uri)[1];
  const bits = [...secret].map((c) => 'ABCDEFGHIJKLMNOPQRSTUVWXYZ234567'.indexOf(c).toString(2).padStart(5, '0')).join('');
  const key = new Uint8Array(bits.match(/.{8}/g).map((b) => parseInt(b, 2)));
  const counter = new Uint8Array(8);
  new DataView(counter.buffer).setUint32(4, Math.floor(Date.now() / 30000));
  const h = new Uint8Array(crypto.hmac('sha1', key.buffer, counter.buffer, 'binary'));
  const at = h[h.length - 1] & 15;
  const n = ((h[at] & 0x7f) << 24) | (h[at + 1] << 16) | (h[at + 2] << 8) | h[at + 3];
  return String(n % 1000000).padStart(6, '0');
}

export function uuid() {
  return 'xxxxxxxx-xxxx-4xxx-8xxx-xxxxxxxxxxxx'.replace(/x/g, () => Math.floor(Math.random() * 16).toString(16));
}

export const today = () => new Date(Date.now() + 2 * 3600_000).toISOString().slice(0, 10); // Africa/Kigali

export function ledgerBalanced(session) {
  const tb = ok(session, 'GET', '/reports/trial-balance');
  return tb.balanced === true && tb.totals.debit === tb.totals.credit;
}
