// Concurrent full rent payments on the same lease: the money is booked once and the ledger balances.
import http from 'k6/http';
import { check, fail } from 'k6';
import { call, ledgerBalanced, ok, signIn, uuid } from './lib.js';

const PARALLEL = Number(__ENV.PARALLEL || 10);

export const options = {
  vus: 1,
  iterations: 1,
  batch: PARALLEL,
  batchPerHost: PARALLEL,
  thresholds: { checks: ['rate==1'], 'http_req_duration{kind:write}': ['p(95)<300'] },
};

export function setup() {
  if (!__ENV.LOAD_ACCOUNT_ID) fail('Set LOAD_ACCOUNT_ID (-e LOAD_ACCOUNT_ID=...).');
  return { manager: signIn('LOAD_MANAGER_EMAIL'), accountant: signIn() };
}

export default function ({ manager, accountant }) {
  const bank = () => ok(accountant, 'GET', '/accounts').find((a) => a.id === __ENV.LOAD_ACCOUNT_ID);
  const owing = () => ok(accountant, 'GET', '/leases/payable').items.filter((x) => BigInt(x.owed || 0) > 0n);
  const due = owing();
  check(due, { 'there are leases to race on (add unpaid leases if not)': (d) => d.length > 0 });

  for (const { lease, owed } of due) {
    const before = BigInt(bank().balance);
    const results = http.batch(
      Array.from({ length: PARALLEL }, () =>
        call(manager, 'POST', `/leases/${lease.ref}/payments`, { amount: owed, method: 'bank', accountId: bank().id, reference: `K6-${uuid().slice(0, 12)}` }, { kind: 'write', expect: [{ min: 200, max: 299 }, 400, 409] }),
      ),
    );
    check(results, {
      'exactly one payment accepted': (rs) => rs.filter((r) => r.status < 300).length === 1,
      'the rest refused': (rs) => rs.every((r) => r.status < 300 || r.status === 400 || r.status === 409),
    });
    check(null, {
      'bank moved once': () => BigInt(bank().balance) - before === BigInt(owed),
      'nothing left owed': () => !owing().some((x) => x.lease.ref === lease.ref),
      'ledger balanced': () => ledgerBalanced(accountant),
    });
  }
}
