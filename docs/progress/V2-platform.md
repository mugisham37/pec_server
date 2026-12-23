# V2: platform surface, performance, clean-up, security

## Built
- Platform API `/api/platform/v1` (old `/api/platform` paths are aliases for one release): companies (list, create, suspend, resume, modules and plan), company detail (usage, users, health), support sessions (reason, read-only by default, end), platform users and roles, platform audit (append-only, hash chained), health (API, worker, queues, outbox lag, errors), announcements plus `GET /api/public/v1/announcements?surface=`.
- Disabled modules return 404 (`@Can` routes, public and account paths).
- Audit: requests insert into `records.audit_queue`; the worker chains. Readers drain before reading.
- First-page-only counts (finance, requisitions, contracts, audit log), 2 s principal cache with Redis invalidation, `pnpm start:cluster`.
- Idempotency interceptor outermost. `pnpm openapi:emit` (server), `pnpm gen:api` (web, needs `DATABASE_URL` and Redis).
- Security: CORS site/admin origins, Turnstile on public checkout and queue, per-surface rate limits, 72 h webhook replay window.
- Web: admin screens rewired, announcement and support banners, `withFirstPage`, dead selectors removed.

## Needs a migration (architect)
The app fails without it: every audited write inserts into `records.audit_queue`.
Tables: `platform.company_features`, `platform.audit_events`, `platform.announcements`, `records.audit_queue`; column `companies.plan`. Custom SQL:

```sql
SELECT infra.protect_tenant_tables();
CREATE TRIGGER audit_queue_no_update BEFORE UPDATE ON records.audit_queue FOR EACH ROW EXECUTE FUNCTION records.forbid_change();
CREATE TRIGGER platform_audit_append_only BEFORE UPDATE OR DELETE ON platform.audit_events FOR EACH ROW EXECUTE FUNCTION records.forbid_change();
CREATE TRIGGER platform_audit_no_truncate BEFORE TRUNCATE ON platform.audit_events FOR EACH STATEMENT EXECUTE FUNCTION records.forbid_change();
```

## Gaps
- Without a worker, history timelines in real estate and events do not show new audit events until `audit.drain()` runs; with one they lag about 250 ms.
- Rentals: properties/cards still offset keyset; maintenance and deals not server paged.
- Real estate, events and shop lists still count on every page.
- Approvals context per-screen reads not done.
- Users, contracts and tax returns: web still reads all pages (`shortcut:` small lists).
- `src/data/contracts` not replaced: the server declares no response schemas. Only platform request bodies use generated types.
- Module gating: checkout hold/orders are not mapped in `featureOfPath` (only the catalog is hidden); `@SignedIn` staff routes are not gated; new public/account paths must be added to `featureOfPath`.
- Production refuses public checkout until `TURNSTILE_SECRET` is set; web needs `NEXT_PUBLIC_TURNSTILE_SITE_KEY`.
- API error counter is per process.
- Web not run in a browser and no `next build`.
- e2e files pass one at a time; run together they fail because suites share a database and each creates `owner@pec.rw`.
- Load target of 1,000 req/s not met (see `load/README.md`).
