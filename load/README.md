# Load tests (k6)

Targets (backend plan §1): p95 < 150 ms reads, p95 < 300 ms money writes, at 1,000 req/s on 2 API instances; zero errors; ledger balanced afterwards.

Run only against a disposable, seeded environment with `NODE_ENV` other than `production` for seeding, and with `THROTTLE_LIMIT` raised (e.g. `10000000`) on the API, since all traffic comes from one IP.

```sh
pnpm build && node --env-file=.env migrate.mjs && pnpm db:seed owner@example.test '<owner password>'
k6 run -e BASE_URL=http://localhost:4000 -e SEED_DEMO_PASSWORD=... load/payment-race.js
k6 run -e BASE_URL=... -e SEED_DEMO_PASSWORD=... -e RATE=1000 -e DURATION=5m load/mixed.js
k6 run -e BASE_URL=... -e SEED_DEMO_PASSWORD=... load/month-close.js   # fresh seed each time
```

`APP_ORIGIN` (default `http://localhost:3000`) must match the API's. `payment-race.js` uses up the unpaid rent of the seed, so reseed before repeating it; it needs a run date on or after the 5th of the month.

If a target is missed, find the slow route by the `name` tag, run `EXPLAIN (ANALYZE, BUFFERS)` on its queries, and add the index in a migration.

## Measured (2026-12-23, one API process on a dev laptop, Postgres in Docker, full demo history seeded)
- payment-race: all checks pass (one payment accepted, rest refused, ledger balanced).
- Single process: `/transactions` ~260 req/s, `/accounts` ~217 req/s (was 84 before removing an N+1), `/me` ~180 req/s. The API process is CPU-bound at 100% of one core; Postgres uses ~4 cores (tab counts/totals are computed on every page).
- Writes (invoice create + issue): ~120 ms serial; ~40 writes/s per company under concurrency, because each write takes the company's numbering and audit hash-chain locks in order.
- mixed.js at 150 req/s on one process: saturates (~100 req/s, p95 in seconds). The §1 target (1,000 req/s on 2 instances) is NOT met on this hardware.
Next steps if needed: run one API process per core (container replicas or cluster), skip tab counts/totals on cursor pages, cache the session principal for a few seconds, move audit chaining to the worker if write throughput per company matters.
