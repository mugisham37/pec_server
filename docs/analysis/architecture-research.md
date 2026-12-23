# PEC server: architecture research

Status: research only, no code changed. Date: 2026-12-22.
Sources: the project's own `AGENTS.md` and `.claude/skills/nestjs*` (checked against Nest 12.5, `@nestjs/authentication` 0.1.6, `@nestjs/authorization` 0.1.4, `@nestjs/drizzle` 0.0.2, `drizzle-orm` 1.0.0-rc), and the Nest docs they cite (https://docs.nestjs.com/llms.txt and chapter `.md` pages). No external web search was needed: the skills are newer than general knowledge and win where they disagree.

---

## 1. Current server state

### Installed (package.json)
| Runtime | Version | Dev | Version |
| --- | --- | --- | --- |
| @nestjs/common, core | ^12.0.1 | @nestjs/cli, schematics | ^12.0.0 |
| @nestjs/platform-node | ^12.7.4 | @nestjs/testing | ^12.0.1 |
| @nestjs/config | ^12.1.1 | vitest, @vitest/coverage-v8 | ^4.1.2 |
| @nestjs/drizzle | ^0.0.2 | supertest | ^7.0.0 |
| drizzle-orm / drizzle-kit | 1.0.0-rc.6 | typescript | ^6.0.2 |
| pg | ^8.23.1 | oxlint (+ tsgolint, type-aware) | ^1.58.0 |
| @nestjs/swagger | ^12.1.3 | prettier | ^3.4.2 |
| @nestjs/terminus | ^12.2.1 | vite | ^8.0.0 |
| @nestjs/throttler | ^6.8.0 | | |
| helmet | ^9.0.0 | | |
| zod | ^4.6.7 | | |

ESM (`"type": "module"`), pnpm, NodeAdapter, Postgres 17 in docker-compose on host port 5436.

### Structure
```
src/main.ts                 NodeAdapter(trustProxy loopback), JSON ConsoleLogger w/ redact, helmet, CORS (list, credentials),
                            /api prefix (health/ready excluded), Swagger /docs, keepAlive 65s, shutdown hooks
src/app.module.ts           ConfigModule (zod envSchema), DatabaseModule, ThrottlerModule (in-memory, per IP), HealthModule
src/config/env.ts (+spec)   NODE_ENV, PORT=4000, DATABASE_URL, DATABASE_POOL_MAX=10, CORS_ORIGINS, THROTTLE_LIMIT, SWAGGER_ENABLED
src/database/               DrizzleModule.forRootAsync with node-postgres pool; schema.ts is empty
src/health/                 /health (liveness), /ready (db select 1, 1s timeout), terminus graceful 2s
test/app.e2e-spec.ts        health + ready against real Postgres
drizzle.config.ts           postgresql, ./src/database/schema.ts -> ./drizzle
```

### Gaps (everything the product needs)
- No domain schema, no migrations folder, no relations file.
- No auth/authz (`@nestjs/authentication`, `@nestjs/authorization` not installed).
- No global validation pipe, no exception filter (error body is Nest default), no request-id middleware.
- No `configureApp(app)` shared by main.ts and tests (skill rule: tests don't run main.ts).
- Throttler is in-memory and in AppModule's providers, so it runs before auth (per-IP only) and is per-instance.
- No Redis, queues, scheduler, locks, idempotency, outbox, storage, mail, observability packages.
- `ThrottlerGuard` registered with `useClass` — can't be overridden in tests (skill: use `useExisting`).
- Committed `dist/` and `tsconfig.build.tsbuildinfo` in the tree — check `.gitignore`.

---

## 2. Rules the plan must obey (from AGENTS.md and skills)

**Packages**: prefer Nest first-party packages before any other library: `@nestjs/authentication`, `@nestjs/authorization`, `@nestjs/cache-manager`, `@nestjs/event-emitter`, `@nestjs/mail`, `@nestjs/storage` (S3), `@nestjs/resilience`, `@nestjs/idempotency`, `@nestjs/outbox`, `@nestjs/webhooks`, `@nestjs/bullmq`, `@nestjs/schedule`, `@nestjs/locks`, `@nestjs/workflows`, `@nestjs/observe`. Keep Drizzle (project already uses it).

**ESM/build**: relative imports end `.js`; `import.meta.dirname`; Vitest `vi.fn()`; run via Nest CLI/tsc, never `tsx`; **never `import type` an injected class** (watch oxlint auto-fix `consistent-type-imports`), but `import type` the `Database` type.

**Structure (nestjs-feature)**: one module per feature folder (module, controller, service, repository, schemas, policy, specs). Controllers = HTTP only (params, one service call, status codes). Services = rules, no HTTP. Repositories = queries. Never return rows; map to response types. No `@Global()` feature modules, no catch-all `SharedModule`. To read another feature's table, import the Drizzle table, not the other module. No `Scope.REQUEST`; per-request data via `AuthenticationContext`/AsyncLocalStorage. CPU-heavy work to a queue or worker_threads.

**HTTP**: `@Post()` that creates nothing → `@HttpCode(200)`; body-less DELETE → 204. Throw Nest exceptions. One global exception filter if the error shape is fixed (handle `HttpException` first; a bare `@Catch()` must not turn 4xx into 500). Register filters/pipes/guards needing DI as `APP_*` providers. Request id in middleware (so 401/403/429 also carry it); validate an incoming id (`^[\w.-]{1,128}$`). Cursor paging with `limit+1`, limit capped in schema. Validate body sizes. Raw body for webhook signatures. `CacheInterceptor` keyed by URL is forbidden on per-user routes.

**Validation**: one style per app. Zod via `StandardSchemaValidationPipe` + `@Body({ schema })`/`@Param('id', { schema })`. Query booleans: `z.stringbool()`. `z.object` strips, `z.strictObject` rejects.

**Data (nestjs-data)**: update/delete by `WHERE id AND owner/tenant` + `.returning()`, no row → 404. No pre-checks for uniqueness: insert and map Postgres `23505` (walk `error.cause`) → 409. Check-then-write in one statement or a transaction. Use `tx` inside transactions (propagate with AsyncLocalStorage, e.g. `nestjs-cls` transactional plugin, if it spans providers). **Never await HTTP/queue/user inside a transaction** → outbox. `bigint`/`numeric` come back as strings from `pg`; money as integer minor units. `timestamptz` UTC. Index (filter, sort) pairs. No N+1. No `drizzle-kit push` on real data. Migrations: `drizzle-kit generate --name=...`, read and commit SQL, apply as a **release step** with >1 instance.

**Auth (nestjs-auth)**: `PasswordHasher` (scrypt) with `verify(password, found?.passwordHash)` before deciding (timing-safe). Sign-in `@HttpCode(200)`. JWT key ≥ 32 bytes, never padded. Refresh tokens rotate with reuse detection. Load the user (and roles) from DB on every request, never trust role claims. `AuthenticationModule` imported **before** `AuthorizationModule`. Authorization is deny-by-default: every handler needs `@Can()`, `@Can.Anyone()` or `@Public()`. 401 vs 403 distinction; 404 instead of 403 where existence is sensitive. Production refuses in-memory session/token stores → register a Drizzle store. Session cookies cross-origin: `session.trustedOrigins` + `app.enableCsrfProtection()`. SSE streams must end on credential revocation. Alert on `refresh-token-reused`. Re-check state at write time (`UPDATE ... WHERE status='pending'`).

**Production**: env via zod at boot; `forRootAsync` with `ConfigService` for module options. JSON logs to stdout via `ConsoleLogger` (no transports), `redact`, never interpolate secrets into messages. Observe (`@nestjs/observe`) first in imports, `enabled` only in prod, never invent keys. Throttler after auth with `getTracker` per user, Redis storage for >1 instance. Health excluded from prefix, `@Public()` + `@SkipThrottle()`. BullMQ: set `attempts`/`backoff`, deterministic `jobId`, `removeOnComplete/Fail`; jobs idempotent. Every instance runs every `@Cron()` → `@nestjs/locks`. `@OnEvent` swallows errors by default. Cron `timeZone: 'Africa/Kigali'`. Production rules for money paths ("`POST /payments` writes exactly one ledger entry pair").

**Testing**: shared `configureApp()`; env in Vitest `test.env`; one DB (schema) per test file; `PasswordHasher({ logN: 10 })` in tests; `TokenService.issue()` to sign in, one real sign-in e2e; inject a clock; assert exact status codes; `ThrottlerGuard` via `useExisting` so it can be overridden.

---

## 3. Recommended production architecture

### 3.1 Shape: modular monolith
One deployable NestJS app (plus the same image run as a worker process), split into bounded-context modules. Microservices are not justified now: one Postgres, one team, strong cross-module transactions (an invoice payment touches invoices, ledger, accounts, audit). Boundaries are enforced by convention: a module exports only application services; other modules call those, or read its tables read-only via imported Drizzle tables (per skill), never its repository internals.

Proposed contexts (mirroring `pec_web/src/domain/permissions.ts` MODULES):
- `identity` (users, sessions, roles, 2FA, invitations), `org` (company, departments, numbering, settings, settings.taxes)
- `ledger` (transactions/income & expenses, double-entry postings), `accounts` (bank accounts, balances), `invoices` (invoices, bills, payments), `budgets`, `reconciliation` (statement import, matching, month-end close), `reports` (read models)
- `requisitions` + `approvals` (workflow, limits, self-approval rule), `taxes`, `contracts`
- verticals: `real-estate`, `events` (ticketing, check-in), `ecommerce` (sell)
- platform: `documents` (storage), `notifications` (in-app/email via outbox), `audit` (hash chain), `search`, `jobs`

Folder per feature as the skill prescribes, e.g. `src/invoices/{invoices.module,controller,service,repository,schemas,policy,*.spec}.ts`. Layering: controller → service (application + domain rules) → repository. Pure domain logic (money math, VAT, approval-limit, penalty calc) goes in plain functions/classes (`invoices.rules.ts`) unit-tested without Nest. Don't add a separate "domain layer" of entity classes on top of Drizzle — extra mapping code for no gain at this size. `shortcut: rules in plain functions; introduce aggregates only if a context's invariants outgrow them.`

### 3.2 Database (Drizzle + Postgres)
- **Postgres schemas per context** (`pgSchema('ledger')`, `pgSchema('identity')`...) — cheap isolation, clear ownership, same DB so transactions still span contexts. One `src/database/schema.ts` re-exports each context's `*.tables.ts`; one `relations.ts` with `defineRelations`.
- **IDs**: UUIDv7 (`uuid` with app-generated v7 or `uuidv7()` on PG18; PG17 → generate in app) — sortable for cursor paging, non-enumerable (skill: sequential ids leak existence). Human document numbers (INV-2026-0001) from a `numbering` table with `SELECT ... FOR UPDATE` per (company, series, year).
- **Money**: `bigint` RWF (RWF has no minor unit in practice; store integer francs) with Drizzle `bigint({ mode: 'bigint' })`; serialise as **string** in JSON (`"125000"`) to stay exact. Never `number` for sums across ledgers. If multi-currency later: (amount_minor bigint, currency char(3)).
- **Ledger**: double-entry `journal_entries` + `postings` (sum = 0 check via deferred constraint trigger or service-level assertion inside the tx). Balances = materialised `account_balances` updated in the same tx with `SELECT ... FOR UPDATE` on the balance row (row locking for money). Posted entries immutable; corrections via reversing entries.
- **Optimistic concurrency** on editable documents: `version int` column, `UPDATE ... WHERE id AND version = $v` → 0 rows = 409.
- **Idempotency**: `@nestjs/idempotency` (first-party, per AGENTS.md) on all money-moving POSTs with an `Idempotency-Key` header; back it with a Postgres or Redis store. Verify its store options when installing; fallback is an `idempotency_keys(key, user_id, request_hash, status, response, created_at)` table.
- **Outbox**: `@nestjs/outbox` — write events in the same tx as the state change; a relay publishes to BullMQ/event handlers (notifications, emails, search index, audit fan-out). This is the skill's answer to "never await I/O in a tx".
- **Audit**: append-only `audit.events` with `prev_hash`, `hash = sha256(prev_hash || canonical_json(event))`, written in the same tx as the change; chain head serialised with an advisory lock (`pg_advisory_xact_lock(company_id)`) to avoid forks. `REVOKE UPDATE, DELETE` on that table from the app role. Mirrors `pec_web/src/domain/audit.ts` (`sealAudit`, `chainHead`) — port that algorithm exactly so existing verification UI still works.
- **Migrations**: `drizzle-kit generate --name`, review SQL, commit, run `drizzle-kit migrate` as a release step (not at boot). Separate DB roles: migrator (DDL) vs app (DML only).
- **Search**: Postgres first — `pg_trgm` GIN indexes for fuzzy name/reference search, `tsvector` generated columns for documents/notes. No Elasticsearch until measured need.

### 3.3 Redis — needed now?
Yes, but only once we run >1 instance or need queues; queues (reminders, penalties, imports, emails) are needed in phase 1, so add it now. Use for: BullMQ (`@nestjs/bullmq`), throttler storage (Redis storage for `@nestjs/throttler`), `@nestjs/locks` backend, `@nestjs/cache-manager` store. **Sessions stay in Postgres** (Drizzle store per the auth docs) — they're durable and auditable; Redis cache in front is an optimisation for later. Add `redis:7-alpine` (or Valkey 8) to docker-compose. Verify the exact Redis client each package expects (`ioredis` for BullMQ) at install time.

### 3.4 Authentication (front end on another origin)
Recommendation: **session cookies via `@nestjs/authentication` `SessionCookieProvider` + `SignInService`, served same-site through a Next.js rewrite** (`/api/*` → pec_server). Reasons:
- HttpOnly `__Host-sid` cookie: tokens never touch JS (XSS can't exfiltrate), server-side revocation is immediate, "where you're signed in" and sign-out-everywhere come free (`SessionService`).
- Same-origin via rewrite removes CORS and third-party-cookie problems; if a separate API origin is unavoidable, use `session.trustedOrigins` + `app.enableCsrfProtection()` (both supported per skill).
- JWT access+refresh is the right choice only for mobile/partner clients — add later as a second provider (`JwtBearerProvider`, order 1) and API keys (`ApiKeyProvider`) for integrations; the guard tries providers in order.
- Password hashing: **use the package's `PasswordHasher` (scrypt)**, not argon2. The user asked for argon2; scrypt is equally memory-hard, has no native dependency, and the skill's timing-safe `verify(…, undefined)` and `needsRehash` depend on it. State this deviation.
- 2FA: the package's TOTP + `@Authenticate({ mfa: true })` on sensitive routes (approvals over limit, user/role changes, bank account edits, exports). Mandatory MFA for ceo, system-admin, finance-manager.
- Throttle sign-in per IP and per account; listen to `AuthenticationEvents` (alert on `refresh-token-reused`, log sign-in/out into audit).
- Production refuses in-memory stores → implement the Drizzle store from the docs ("Keep sessions and tokens in your database") and run its contract tests.

### 3.5 Authorization (RBAC + ABAC)
`@nestjs/authorization` policies, one per module, ported from `pec_web/src/domain/permissions.ts`:
- Move the role × module `MATRIX` (levels none<view<own<department<edit<full + flags a/x/d/c/s), `check()`, and `rules.ts` approvalLimit into a **shared, framework-free package** (see §4) so web and server evaluate the same table. Server is the authority; the web copy only hides UI.
- Route level: `@Can(InvoicePolicy, 'create')`. Record level in services: `authorization.authorize(InvoicePolicy, 'approve', user, invoice)` for `own`/`department` scope, `over-limit`, `self-approval`, inactive/expired user.
- List queries filter in SQL by scope (department/own), never post-filter.
- Hierarchy (system owner/tenant/user): add `company_id` (tenant) to every business table now even if one tenant at launch; every repository query scopes by it; policies check it. Consider Postgres RLS later as defence-in-depth (`SET LOCAL app.company_id` per tx). `before()` bypasses only for read-only system-owner abilities; money rules (self-approval) live in policies with no bypass (skill warning).
- Map denial reasons to the web's DENIAL_TEXT codes in the problem body (`reason: 'over-limit'`).

### 3.6 Validation and contracts
**Zod 4 + `StandardSchemaValidationPipe`** (already installed, project uses zod for env, skill-preferred, appears in OpenAPI automatically with Zod ≥4.2, same lib as pec_web). Not class-validator: two schema systems for nothing, `@IsOptional` null pitfalls. Bind globally (APP_PIPE) via `configureApp`. Use `z.strictObject` for money-moving bodies.

### 3.7 OpenAPI
`@nestjs/swagger` already set up; zod schemas show up automatically. Generate `openapi.json` in CI (script that boots the app module without listening and writes the doc), commit/publish it — it's the input to the client generator in §4. Swagger UI off in production (`SWAGGER_ENABLED=false`).

### 3.8 Errors: RFC 9457 problem+json
One global `APP_FILTER` (pattern from `nestjs-feature/references/http.md`, written for NodeAdapter via `HttpAdapterHost.httpAdapter.reply`): `Content-Type: application/problem+json`, body `{ type, title, status, detail, instance, requestId, code, reason?, errors?: [{ path, message }] }`. `code` uses the web's ApiError codes (`forbidden|not-found|invalid|conflict|network`→`unavailable`) plus `unauthenticated`, `rate-limited`. Map `23505`→409, zod issues→400 `errors[]`, `AuthorizationError`→403/401. Unknown errors: log with requestId, generic 500. Keep `WWW-Authenticate`/`Retry-After` headers.

### 3.9 Pagination
Cursor: `?limit=20&cursor=<opaque base64 of (sort_key, id)>`, `limit` capped 100, `limit+1` fetch, response `{ items, nextCursor }`. Keyset on `(created_at, id)` or `(id)` with UUIDv7. Totals only where the UI really shows them, via a separate cheap/approximate count endpoint.

### 3.10 Observability
- Logs: keep `ConsoleLogger({ json: true, redact })` (skill: JSON to stdout, no transports). pino isn't needed — the skill-blessed built-in is adequate; add pino only if log volume benchmarking shows ConsoleLogger as a bottleneck.
- Request id: middleware (first), accept validated `x-request-id` or generate, set response header, put in AsyncLocalStorage, include in logs and problem bodies; web sends it (§4).
- APM/traces/metrics: `@nestjs/observe` (official, no manual spans, records jobs too). If vendor-neutral OpenTelemetry is a hard requirement, `@opentelemetry/sdk-node` + auto-instrumentations (pg, http, ioredis) exporting OTLP, and Prometheus metrics via `prom-client` on a separate port. Pick one; Observe is the lower-effort default. User must run `npx @nestjs/observe link` themselves.
- Production rules on money paths (see §2).

### 3.11 Security
helmet (present); CORS allowlist with credentials (present; unnecessary if same-origin rewrite); body limit (e.g. 100 kB JSON, uploads go direct to S3); `trustProxy` set correctly for the real LB; throttler per user after auth + stricter named throttlers on sign-in/2FA/password reset; CSRF protection with sessions; MFA; audit chain server-side; PII: encrypt national ID/TIN/bank numbers at column level (AES-GCM with key from secret manager, keep a blind index HMAC for lookup), redact in logs, minimum data in audit `before/after`. DB least privilege, TLS to DB, secrets from platform not `.env`. Dependency scanning (`pnpm audit`, Renovate). Webhooks (mobile money/bank) via `@nestjs/webhooks` with raw-body signature checks.

### 3.12 File storage
`@nestjs/storage` with an S3-compatible driver (MinIO in docker-compose for dev; R2/S3 in prod). Flow: `POST /documents/upload-url` → presigned PUT (content-type + max size bound, short expiry) → client uploads → `POST /documents/:id/complete` verifies object (HEAD size/type), records metadata + sha256, links to entity. Downloads via short-lived presigned GET after a policy check. Virus scan as a queued job before status `available`. Private bucket only.

### 3.13 Background jobs
`@nestjs/bullmq` workers in a separate process (same image, `node dist/worker.js`) so request latency isn't affected. `@nestjs/schedule` crons guarded with `@nestjs/locks`, `timeZone: 'Africa/Kigali'`. Jobs: rent/invoice reminders, late penalties (idempotent: deterministic jobId `penalty:${invoiceId}:${period}` + unique constraint on penalty rows), month-end close steps, recurring invoices, bank statement / Excel imports (stream parse, chunked inserts, progress via SSE), report exports, outbox relay, email/SMS. Anything spanning days (approval chains with escalations) → evaluate `@nestjs/workflows`. All jobs: `attempts`+`backoff`, `removeOnComplete/Fail`.

### 3.14 Scaling and caching
- Stateless API (sessions in DB, rate limits/locks in Redis), N replicas behind LB, NodeAdapter (fastest per Nest docs). Node is single-threaded: run one process per vCPU (container replicas, not cluster module).
- Pooling: keep `DATABASE_POOL_MAX` small per instance (10) and put **PgBouncer in transaction mode** in front of Postgres once replicas × pool > ~100 connections. Caveat: transaction pooling breaks session-level features (`SET` without `LOCAL`, session advisory locks, prepared statements by name) — use `SET LOCAL`/`pg_advisory_xact_lock` only.
- Read replicas later for reports (a second Drizzle client injected under its own token); reports tolerate lag, money writes never read from replicas.
- Caching: read-mostly reference data (roles matrix, tax rates, company settings, departments) in `@nestjs/cache-manager` with explicit invalidation on write; **no** URL-keyed `CacheInterceptor` on per-user routes; HTTP `ETag` on list/detail GETs. Reports from materialised views refreshed by jobs.
- "Hundreds of millions of requests" realism: that's ~1–4k RPS sustained per 100M/day. One NodeAdapter instance does several thousand simple RPS; DB is the real ceiling. Targets below are honest and testable.

### 3.15 Load testing (k6)
Scripts in `pec_server/load/` run against a production-like stack. Initial SLOs: reads p95 < 150 ms, p99 < 400 ms; money writes p95 < 300 ms; error rate < 0.1 %; 1,000 RPS mixed load on 2 API replicas + 1 DB (scale target later). Scenarios: login burst, list pages with cursors, concurrent payments on the same invoice (asserts exactly-once via idempotency + row lock, balances reconcile), import job under load. Run in CI nightly, not per PR.

---

## 4. Shared contracts and the front-end HTTP client

### Options (two separate git repos)
| Option | Pros | Cons |
| --- | --- | --- |
| A. Published package `@pec/contracts` (zod schemas + permission matrix + money/VAT rules), private npm/GitHub Packages | One source of truth, runtime validation both sides, rules shared exactly | Publish/version step; registry auth in CI; both repos pin versions |
| B. OpenAPI → generated TS client/types (e.g. `openapi-typescript` + `openapi-fetch`, or `orval` for axios + TanStack Query) | No shared runtime code, contract = what the server actually serves, language-agnostic | Loses zod refinements and shared business rules (permissions matrix still duplicated) |
| C. Copy-sync script (`contracts/` folder copied by a script, checked by CI hash) | Zero infra | Drift risk, manual |
| D. Merge into one pnpm workspace monorepo | Simplest sharing | Contradicts the two-repo setup just pushed |

**Recommendation: A + B together, staged.** Phase 1: `@pec/contracts` as a small pnpm package published to GitHub Packages (zod request/response schemas, enums, permissions MATRIX/`check()`, `sealAudit`). The server imports schemas for `@Body({ schema })`; OpenAPI is generated from them. Phase 2: generate web types from `openapi.json` in CI as a drift check (contract test). If publishing feels heavy early, start with C (git submodule `contracts/` in both repos) and switch to A without code changes since import paths stay `@pec/contracts`. Risk: domain code in pec_web (`domain/permissions.ts` imports `data/clock.ts`) must be made pure before extraction.

### Axios client design (pec_web)
`src/data/api/http.ts`:
- `axios.create({ baseURL: process.env.NEXT_PUBLIC_API_URL ?? '/api', withCredentials: true, timeout: 15_000 })`.
- Request interceptor: `X-Request-Id` (`crypto.randomUUID()`); for POST/PUT/PATCH/DELETE on money routes an `Idempotency-Key` (generated once per user action and reused on retry — pass it from `useMutation`, not per HTTP attempt); CSRF header if the server sets one.
- Response interceptor: map `application/problem+json` to the existing `ApiError(message, code)` (`detail`→message, `code`→code, `reason`→DENIAL_TEXT); network errors/timeouts → `ApiError(..., 'network')`; 401 → with sessions, trigger a single `session-expired` event (redirect to sign-in); if JWT is used, a single-flight refresh queue that replays waiting requests once and logs out on refresh failure.
- Retries: idempotent GETs only (2 tries, backoff); never auto-retry writes without the same idempotency key.

Plugging in without touching components: the components call `api.*` functions through `useQuery(fn, deps)` / `useMutation(fn)`. Keep those signatures and swap each `api` module's body from `request(() => db...)` to `http.get(...).then(r => schema.parse(r.data))`. Problem: today `useQuery` re-runs on every local-store write (`useDb()` in deps); with a real backend nothing triggers refetch. **Recommend TanStack Query (`@tanstack/react-query` v5)** behind the same `useQuery`/`useMutation` facade: keep the `{ data, error, loading, retry }` / `{ run, pending, error }` return shapes, derive the queryKey from `fn.name + deps` (or add an optional key param), and have mutations invalidate by module key. Gains caching, dedupe, background refetch, and SSR hydration without editing atoms→routes. Migrate module by module; the fake `request()` stays for unmigrated modules.

---

## 5. Testing strategy
- **Unit (ms)**: pure rules (money, VAT, penalties, approval limits, permission matrix, audit hashing) and policies as plain classes; services with stubbed repositories via `Test.createTestingModule`. Inject a clock.
- **Integration**: repositories and transactions against real Postgres. Testcontainers (`@testcontainers/postgresql`) per Vitest worker, or the compose Postgres with **one schema/database per test file** (skill rule), migrations applied in `globalSetup`. Concurrency tests: two parallel payments on one invoice → one succeeds, one 409/idempotent replay; balances sum. (PGlite is the skill's lighter option but lacks real locking semantics — not for money tests.)
- **E2E (supertest)**: `configureApp(app)` shared with main.ts, NodeAdapter in `createNestApplication`, one real sign-in route test, then `TokenService.issue()`/`SessionService.create()` for the rest; per route: happy path, bad body 400, unauth 401, forbidden 403, missing 404, exact status codes, problem+json shape, request-id header.
- **Contract**: CI generates `openapi.json`; web CI regenerates types and fails on diff; zod schemas from `@pec/contracts` parsed against e2e responses.
- **Load**: k6 (§3.15), nightly.
- Coverage gates on domain/rules and money services, not globally.

---

## Top recommendations
1. Modular monolith, context per Postgres schema, `company_id` tenancy from day one, money as `bigint` RWF serialised as strings, double-entry ledger with row locks.
2. First-party Nest packages throughout: authentication (sessions, scrypt, TOTP), authorization (policies ported from the web matrix), idempotency, outbox, bullmq + schedule + locks, storage, observe.
3. Session cookies via same-site Next.js rewrite; JWT/API keys later as extra providers.
4. Zod everywhere + shared `@pec/contracts` package; problem+json errors mapped to the web's `ApiError`.
5. Axios instance behind the existing `useQuery`/`useMutation` signatures, backed by TanStack Query.

## Risky choices / open points
- `@nestjs/drizzle` is 0.0.2 and `drizzle-orm` is an RC: pin exact versions, keep a thin repository layer so swapping is local.
- First-party packages not yet installed (authentication 0.1.x, idempotency, outbox, locks, storage) are young; verify each against its docs page on install, especially store backends.
- scrypt instead of the requested argon2 (deliberate; follow the skill).
- PgBouncer transaction mode restricts session features; design for `SET LOCAL` and xact-level advisory locks from the start.
- Extracting `pec_web/src/domain` into a shared package requires removing its dependency on `data/clock.ts`.
- "Millions of concurrent requests" needs measurement, not assumptions; start with the k6 SLOs above and scale DB first.
