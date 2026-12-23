// Mixed read/write at the §1 targets: reads p95 < 150 ms, money writes p95 < 300 ms, 1,000 req/s.
import { check } from 'k6';
import { ledgerBalanced, ok, send, signIn, today } from './lib.js';

const RATE = Number(__ENV.RATE || 1000);
const WRITE_SHARE = 0.05;

export const options = {
  scenarios: {
    mixed: { executor: 'constant-arrival-rate', rate: RATE, timeUnit: '1s', duration: __ENV.DURATION || '2m', preAllocatedVUs: 200, maxVUs: 1000 },
  },
  thresholds: {
    'http_req_duration{kind:read}': ['p(95)<150'],
    'http_req_duration{kind:write}': ['p(95)<300'],
    http_req_failed: ['rate==0'],
    checks: ['rate==1'],
    dropped_iterations: ['count==0'],
  },
};

export function setup() {
  return { session: signIn('jeanne.uwamahoro') };
}

const READS = ['/me', '/accounts', '/leases/payable', '/invoices', '/transactions', '/reports/trial-balance'];

export default function ({ session }) {
  if (Math.random() < WRITE_SHARE) {
    // Draft + issue: the issue posts to the ledger.
    const draft = send(
      session,
      'POST',
      '/invoices',
      { customer: { name: 'Load Test Customer' }, departmentId: 'admin', issueDate: today(), dueDate: today(), lines: [{ description: 'Load test', quantity: 1, unitPrice: '10000' }] },
      { kind: 'write' },
    );
    if (check(draft, { 'invoice created': (r) => r.status < 300 })) {
      const issued = send(session, 'POST', `/invoices/${draft.json('ref')}/issue`, {}, { kind: 'write' });
      check(issued, { 'invoice issued': (r) => r.status < 300 });
    }
  } else {
    const res = send(session, 'GET', READS[Math.floor(Math.random() * READS.length)]);
    check(res, { 'read ok': (r) => r.status === 200 });
  }
}

export function teardown({ session }) {
  if (!ledgerBalanced(session)) throw new Error('Ledger does not balance after the load test.');
  ok(session, 'GET', '/me');
}
