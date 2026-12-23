# Observability

Sources: JSON logs on stdout in production (one `Http` line per request: `METHOD path status NNms`, with `requestId`), `GET /health` (liveness), `GET /ready` (database and Redis, 503 otherwise), managed Postgres/Redis metrics, and SQL on the outbox. There is no `/metrics` endpoint: derive HTTP metrics from the logs or the load balancer.

## Dashboard and alerts

| Signal | How to measure | Warn | Page |
|---|---|---|---|
| Availability | external check of `/ready` every 30 s | 1 failure | 2 min down |
| Error rate | 5xx / all requests (logs or LB), 5 min | > 0.5% | > 2% |
| Latency p95, reads (GET) | from `Http` lines, 5 min | > 150 ms | > 500 ms for 10 min |
| Latency p95, writes | same, non-GET | > 300 ms | > 1 s for 10 min |
| Auth abuse | 429 and failed sign-ins per minute | 5x baseline | |
| Queue depth | `LLEN bull:domain-events:wait` (and the jobs queue) | > 100 for 5 min | > 1000 or growing 15 min |
| Failed jobs | `ZCARD bull:domain-events:failed` | > 0 | > 20 |
| Outbox lag | oldest unsent message (query below) | > 60 s | > 5 min |
| Dead letters | `select count(*) from nest_outbox.dead_letters` | > 0 | |
| Ledger | nightly `select sum(debit) - sum(credit) from finance.journal_lines` | | != 0 |
| Worker alive | process/restart count from the platform | restarts > 3 per 10 min | none running |
| Postgres | connections, CPU, storage | 70% | 85% |
| Redis | memory, evictions | 70% | any eviction |
| Backups | age of last successful backup | > 26 h | > 48 h |

```sql
select coalesce(extract(epoch from now()) * 1000 - min(available_at), 0) / 1000 as lag_seconds
from nest_outbox.messages
where available_at <= extract(epoch from now()) * 1000;
```
