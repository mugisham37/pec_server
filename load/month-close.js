// Month close: reports and the close workspace under concurrency, then lock the month.
// Needs a freshly seeded database (it enrols 2-step verification and locks PERIOD).
import { check } from 'k6';
import { ledgerBalanced, ok, send, signIn } from './lib.js';

const PERIOD = __ENV.PERIOD || '2025-11'; // before the books start, so no account needs reconciling

export const options = {
  scenarios: { close: { executor: 'constant-vus', vus: Number(__ENV.VUS || 20), duration: __ENV.DURATION || '1m' } },
  thresholds: {
    'http_req_duration{kind:read}': ['p(95)<150'],
    'http_req_duration{kind:write}': ['p(95)<300'],
    http_req_failed: ['rate==0'],
    checks: ['rate==1'],
  },
};

export function setup() {
  const finance = signIn('diane.kamanzi', { mfa: true });
  const ceo = signIn('patrick.nshuti', { mfa: true });
  ok(finance, 'POST', '/month-closes', { period: PERIOD }, { kind: 'write' });
  for (const task of ['petty-cash', 'accruals', 'inventory', 'vat-paye', 'review-pnl']) ok(finance, 'PUT', `/month-closes/${PERIOD}/tasks/${task}`, { done: true }, { kind: 'write' });
  return { finance, ceo };
}

const READS = [`/month-closes/${PERIOD}`, '/reports/trial-balance', '/reports/aging', '/reconciliations', '/finance/overview'];

export default function ({ finance }) {
  const res = send(finance, 'GET', READS[__ITER % READS.length]);
  check(res, { 'read ok': (r) => r.status === 200 });
}

export function teardown({ finance, ceo }) {
  const submitted = ok(finance, 'POST', `/month-closes/${PERIOD}/lock`, {}, { kind: 'write' });
  const locked = ok(ceo, 'POST', `/month-closes/${PERIOD}/lock`, {}, { kind: 'write' });
  if (submitted.status !== 'in-review' || locked.status !== 'locked') throw new Error(`lock: ${submitted.status} -> ${locked.status}`);
  if (!ledgerBalanced(finance)) throw new Error('Ledger does not balance after month close.');
}
