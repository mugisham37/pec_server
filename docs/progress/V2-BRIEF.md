# V2 builder brief (read with docs/platform-plan-v2.md and docs/progress/BRIEF.md)
Decisions taken (defaults from plan §19 unless noted):
- NO monorepo merge (architect change): keep pec_server and pec_web. Public site, customer account, platform admin console and field apps live in pec_web as route groups `(site)`, `(account)`, `(admin)`, `field/`, separated by hostname middleware (SITE_HOST / CONSOLE_HOST / ADMIN_HOST env; on localhost: /site-preview etc. not needed — paths `/` = console when host is console; dev uses hosts site.localhost, console.localhost, admin.localhost).
- API surfaces on the same Nest app: staff `/api/v1`, public `/api/public/v1` (@Public, cached, no PII), account `/api/account/v1` (party session, every query scoped by partyId), platform `/api/platform/v1`, webhooks `/api/hooks/*` (signature-checked, idempotent, raw stored).
- Providers: interface + simulator (default in dev/test) + real adapter written to provider docs; selected per company by provider settings. Never call providers inside a DB transaction; go through outbox/jobs.
- Money: whole RWF bigint; all postings via LedgerService. Payments go through payment intents (src/payments).
- New tables: own schema file per module under src/database/schema/<module>.ts, exported from schema/index.ts (append only). Do NOT generate migrations (architect does). Register modules in app.module.ts by appending.
- Rules: ESM .js imports, zod via @Body({schema}), @Can for staff, AppError for errors, audit every write, idempotency on money writes, RLS company_id on every tenant table (follow existing table base()).
- Build only; at the end run `npx tsc --noEmit -p tsconfig.json` and fix your errors. No lint/tests/build unless told. Don't commit. Never read .env files.
- Write docs/progress/V2-<your-area>.md: what you built, endpoints, tables, what's left.
