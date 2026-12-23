# Load tests (k6)

Targets (backend plan §1): p95 < 150 ms reads, p95 < 300 ms money writes, at 1,000 req/s on 2 API instances; zero errors; ledger balanced afterwards.

Run only against a disposable staging environment (the scripts post real money entries), with `THROTTLE_LIMIT` raised (e.g. `10000000`) on the API, since all traffic comes from one IP.

Prepare a staging company (there is no seed):

1. Migrate, then create the platform owner: `OWNER_EMAIL=... OWNER_PASSWORD=... pnpm db:owner`.
2. As the owner, create a company (`POST /api/v1/platform/companies`); accept the invite for its first user.
3. Invite an accountant, a finance manager, a real-estate department manager and a CEO, and give them all the same password (`LOAD_PASSWORD`). Leave 2-step verification off for the finance manager and CEO: `month-close.js` enrols it.
4. Add a bank account with an opening balance (its id is `LOAD_ACCOUNT_ID`, from `GET /api/v1/accounts`) and at least one lease with unpaid rent.

```sh
k6 run -e BASE_URL=... -e LOAD_PASSWORD=... -e LOAD_EMAIL=<accountant> -e LOAD_MANAGER_EMAIL=<property manager> -e LOAD_ACCOUNT_ID=... load/payment-race.js
k6 run -e BASE_URL=... -e LOAD_PASSWORD=... -e LOAD_EMAIL=<accountant> -e RATE=1000 -e DURATION=5m load/mixed.js
k6 run -e BASE_URL=... -e LOAD_PASSWORD=... -e LOAD_EMAIL=<finance manager> -e LOAD_CEO_EMAIL=<ceo> load/month-close.js   # once per company and PERIOD
```

`APP_ORIGIN` (default `http://localhost:3000`) must match the API's. `payment-race.js` pays off every unpaid lease, so add new unpaid rent before repeating it.

If a target is missed, find the slow route by the `name` tag, run `EXPLAIN (ANALYZE, BUFFERS)` on its queries, and add the index in a migration.

## Measured (2026-12-23, one API process on a dev laptop, Postgres in Docker, full history of the since-removed demo seed)
- payment-race: all checks pass (one payment accepted, rest refused, ledger balanced).
- Single process: `/transactions` ~260 req/s, `/accounts` ~217 req/s (was 84 before removing an N+1), `/me` ~180 req/s. The API process is CPU-bound at 100% of one core; Postgres uses ~4 cores (tab counts/totals are computed on every page).
- Writes (invoice create + issue): ~120 ms serial; ~40 writes/s per company under concurrency, because each write takes the company's numbering and audit hash-chain locks in order.
- mixed.js at 150 req/s on one process: saturates (~100 req/s, p95 in seconds). The §1 target (1,000 req/s on 2 instances) is NOT met on this hardware.
Next steps if needed: run one API process per core (container replicas or cluster), skip tab counts/totals on cursor pages, cache the session principal for a few seconds, move audit chaining to the worker if write throughput per company matters.
