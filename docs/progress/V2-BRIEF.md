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

## Wave 2 (business processes, full stack)
Wave 1 exists (read its docs/progress/V2-*.md and pec_web/docs/progress/V2-web-foundation.md before starting):
parties + party accounts (src/parties: @AccountRoute(), AccountContext, partyScope()), payments (src/payments: PaymentsService.createIntent, PaymentPurposeRegistry handlers), providers (src/providers), comms (CommsService.send(eventKey,...), templates), document templates + signatures (src/templates), work items + support (src/work), analytics KPIs (src/analytics), locations + seat maps (src/locations), stock per location + costing (src/stock), checkout/holds/promotions/price lists + public catalog/events (src/checkout, src/commerce).
Web: (site) public, (account), (admin) route groups; components/site primitives; tokens in src/styles/tokens; field shell at /field; data via src/data/http axios; account API client in src/data/account or similar (check).
Rules for wave 2 agents:
- Full stack: server module + migrationless schema changes (I generate migrations) + staff console screens + account/public screens + field screens + unit tests; every endpoint called by a screen must exist.
- Every account query uses partyScope(); public endpoints never return personal data.
- Money through PaymentsService / LedgerService only. Messages through CommsService. Documents through templates. Tasks through work items.
- New schema tables go in the right existing schema file or a new file; append to schema/index.ts and app.module.ts only.
- Console navigation: add your business's new pages in the life-cycle order of plan §10.1 in src/components/shell (coordinate: only edit your business's section of the nav).
- Finish with server `npx tsc --noEmit -p tsconfig.json` + `pnpm test` (your specs) and web `pnpm exec tsc --noEmit` + `pnpm lint` (0 errors). Don't commit. Don't read .env files.
- Report in docs/progress/V2-<area>.md: built, endpoints, tables, screens, gaps.

## Wave 3 (close every reported gap)
Same rules as wave 2, plus: finish with server `npx tsc`, `pnpm test`, and web `pnpm exec tsc --noEmit`, `pnpm lint` (0 errors) AND `pnpm exec next build` (must pass; dynamic routes need generateStaticParams or `export const instant = false`, client hooks inside <Suspense>). Don't generate migrations; list schema changes. e2e files: each gets its own DB copy automatically (test/per-file-db.ts); run your e2e file with `pnpm test:e2e test/<file>` after I migrate — if you need it earlier, say so in the report.
