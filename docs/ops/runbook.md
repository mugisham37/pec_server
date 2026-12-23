# Runbook

## Topology
`pec_web` (public) -> API (`node dist/main.js`, 2+ instances) and worker (`node dist/worker.js`, 1+), managed Postgres 17, managed Redis 7, private S3 bucket. API and worker are the same image.

## Before the first production release
- Mail and SMS are log-only, and EBM / TIN / mobile money / bank feed / OCR adapters are mocks that refuse to run in production. Configure real ones before users depend on them.
- The database user must be able to `CREATE ROLE` (the security migration creates `pec_app` and grants it to the migrating user). Run migrations and the app as the same user.
- The API trusts `x-forwarded-for` only from loopback. Behind a load balancer or the web proxy, rate limits key on the proxy's IP; fix the trusted-proxy setting in `src/main.ts` for your network (see security.md).
- Set the Redis eviction policy to `noeviction` (BullMQ requirement).

## Deploy
1. Merge to `main`, CI green.
2. Server: `git tag vX.Y.Z && git push origin vX.Y.Z`. The release workflow builds the image, runs `node migrate.mjs`, then calls the deploy hook.
3. Web: tag pec_web after the API is healthy.
4. Check `GET /health` (200) and `GET /ready` (200: database and Redis), then error rate and p95 for 15 minutes.

## Migrations
A release step, run once, before new code starts; the app never migrates itself. Keep them backward compatible (expand, deploy, contract in a later release) because old instances serve during rollout. No down migrations: fix forward.

## Rollback
Redeploy the previous image digest (API and worker together), then the previous web image. The schema stays; this is safe only if migrations were backward compatible. If data was corrupted, restore (below) rather than editing ledger rows: the ledger and audit log are append-only, so correct with reversing entries.

## Backup and point-in-time restore (Postgres)
- Enable the provider's automated daily backups **and** WAL archiving / PITR; retention at least 30 days. Keep a weekly `pg_dump -Fc` in another account or region.
- Enable bucket versioning for S3 (documents). Redis holds queue and rate-limit state; undelivered events stay in the Postgres outbox until relayed.
- Restore: (1) scale API and worker to 0; (2) restore to a **new** instance at a timestamp just before the incident; (3) verify: `select sum(debit) = sum(credit) from finance.journal_lines;`, row counts, latest `records.audit_events`; (4) point `DATABASE_URL` at it, start, run `POST /api/v1/audit-events/verify`; (5) keep the old instance until reconciled. Events already relayed after the restore point may be delivered again or lost: check mobile money and e-mail side effects by hand.
- Drill a restore quarterly and record the time it took.

## Rotating secrets
| Secret | Effect | How |
|---|---|---|
| Database / Redis / S3 credentials | none if overlapped | Create the new credential, update secrets, redeploy, revoke the old |
| `SESSION_SECRET`, `CSRF_SECRET` | users may need to reload or sign in again | Replace, redeploy all instances at once |
| `PII_KEY` | **existing PII and TOTP secrets become unreadable** | Do not swap. Needs a re-encryption job (not written yet) |
| `TICKET_QR_SECRET` | every issued QR is void | Only between events; reissue tickets |

A leaked secret is an incident: rotate first where safe, then investigate.

## Incidents
1. Acknowledge, name one owner, note the time.
2. Triage: `/ready`, recent deploys, error logs filtered by `requestId` (returned to clients as `x-request-id`).
3. Mitigate: roll back, scale, or block the source. Money in doubt: stop the worker to halt side effects and reconcile before restarting.
4. Failed jobs stay in the BullMQ `failed` set; undeliverable messages in `nest_outbox.dead_letters`. Fix the cause, then retry them.
5. Personal data exposed: notify per Rwanda's Law 058/2021 (within 48 hours to the supervisory authority).
6. Write up cause, impact and the preventing change within a week.

## First deploy: create the platform owner
Run once after migrations, in the API image: `OWNER_EMAIL=... OWNER_PASSWORD=... node dist/database/seed/owner.js` (or `pnpm db:owner`). It creates only the platform owner, never demo data; re-running is a no-op. `pnpm db:seed` (demo company + history) refuses to run in production.
