# PEC back end and integration plan

This builds the real back end (`pec_server`), then connects the finished front end (`pec_web`) to it. The demo data is removed screen by screen, through every layer from the data hooks up to the routes, until the whole app runs on the real API.

**Order (as requested):**

- **Part A** builds every back-end capability to production standard and proves it with tests.
- **Part B** connects the front end.
- **Part C** hardens, automates and ships.

**Inputs this plan relies on**

| Doc                                                        | What it gives                                                                                                                                              |
| ---------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `docs/analysis/endpoint-catalog.md`                        | Every front-end data function (≈407 exports) mapped to ≈387 REST endpoints: permission, side effects, idempotency, request/response shape, entities, rules |
| `docs/analysis/architecture-research.md`                   | Current server state, the team's Nest skill rules, stack recommendations                                                                                   |
| `AGENTS.md` + `.claude/skills/nestjs*`                     | How Nest code must be written here (first-party packages first, ESM, Vitest)                                                                               |
| `pec_web/src/domain/*`, `pec_web/src/data/api/*`           | The behaviour to reproduce: types, rules, permissions, flows                                                                                               |
| `pec_web/docs/flow-audit.md`, `implementation-plan(-2).md` | User journeys per role that must work end to end                                                                                                           |

---

## 1. Quality bar

| Area            | Target                                                                                                                                                                        |
| --------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Correctness     | Every rule the demo enforces is enforced by the server. Money never double-posts and the ledger always balances (debits = credits, checked by the DB)                         |
| Security        | OWASP ASVS L2. Deny by default, server-side permissions, every write audited, secrets only in env, PII encrypted                                                              |
| Performance     | p95 under 150 ms for reads and under 300 ms for money writes at 1,000 req/s on 2 app instances. Measured with k6                                                              |
| Scale           | Stateless API, scales out horizontally. 100 M requests/day is about 1–4k req/s average; the database is the limit, addressed by pooling, indexes, caching, then read replicas |
| Reliability     | Idempotent money writes, transactional outbox for side effects, retries with circuit breakers on outside calls, graceful shutdown, health/readiness                           |
| Operability     | Structured logs with request ids, traces, metrics, problem+json errors, OpenAPI docs                                                                                          |
| Maintainability | Modular monolith by business area; the team's Nest rules (§3) followed exactly; ≥ 85% line coverage on domain and services                                                    |

---

## 2. User hierarchy

The demo has one company. The back end is **multi-company from day one**.

| Level | Role                                          | Scope                                                                                                                                                                                      |
| ----- | --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| 1     | **Platform owner** (`platform-owner`)         | Creates, suspends and archives companies; platform health and usage; impersonates a company admin (reason required, read-only by default, always audited). No company money data otherwise |
| 2     | **Platform support** (`platform-support`)     | Read-only company metadata; can reset a user's 2FA on request (audited)                                                                                                                    |
| 3     | **Company owner** = `ceo`                     | Everything in their company, no approval limit                                                                                                                                             |
| 4     | `system-admin`                                | People, roles, settings; no money actions                                                                                                                                                  |
| 5     | `finance-manager` (5 M limit), `accountant`   | Money modules                                                                                                                                                                              |
| 6     | `department-manager` + department (2 M limit) | Their department                                                                                                                                                                           |
| 7     | `department-staff`, `door-staff` (minimum)    | Their own records and their department; door staff: check-in and box office only                                                                                                           |
| side  | `auditor`                                     | Read-only with an access end date                                                                                                                                                          |

- Company permissions are the **S55 matrix**, editable per company in Roles & permissions. Defaults are seeded from `pec_web/src/domain/permissions.ts`.
- **Isolation:**
  - Every business table has `company_id`, and repositories require the session's company.
  - Postgres Row-Level Security (`SET LOCAL app.company_id`) is the second safety net.
  - Platform tables live in their own `platform` schema, behind the `/api/v1/platform/*` routes with mandatory 2FA.

---

## 3. Rules every agent must follow (from AGENTS.md and the skills)

1. **First-party `@nestjs/*` packages before any other library** (list in §10).
2. ESM throughout: relative imports end in `.js`, `import.meta.dirname`, Vitest with `vi.fn()`.
3. One folder per feature. Controller = HTTP only; service = rules; repository = queries. Raw database rows never leave the repository; map them to response types.
4. Never `import type` a class that gets injected.
5. Global deny: every route needs `@Can(...)` or `@Public()`.
6. Sign-in compares the password the same way whether or not the email exists, so timing reveals nothing.
7. Uniqueness: insert, then map the unique-violation error to 409. No check-then-insert.
8. No awaiting outside calls inside a transaction; use the outbox.
9. Lists use cursor pagination.
10. Migrations run as a release step, never at app start.
11. Scheduled jobs run on one instance, using `@nestjs/locks`.
12. Tests use their own database per test file.
13. Validation is Zod through Nest's `StandardSchemaValidationPipe` (`@Body({ schema })`). No class-validator.
14. `NodeAdapter` (already set up) is the HTTP adapter.

---

## 4. Architecture

### 4.1 Processes and layout

- **api**: HTTP server, scales to N instances.
- **worker**: same codebase, separate entrypoint (`src/worker.ts`). Runs BullMQ consumers, the outbox relay, scheduled jobs and imports. Also scales out.
- **Infra:** Postgres 17, Redis 7, S3-compatible storage (MinIO locally).

```
src/
  main.ts · worker.ts · app.setup.ts (shared bootstrap for main, worker, tests)
  shared/    money · ids (UUIDv7) · clock · pagination · problem+json · zod pipe · request-id
             permissions (policies) · tenancy (company scope + RLS) · audit · outbox · idempotency
             numbering · storage · notify (mail/SMS) · adapters (EBM, TIN, MoMo, Airtel, bank)
  database/  drizzle client · schema/<context>.ts · migrations/ · seed/
  platform/  identity/  org/  finance/  operations/  real-estate/  events/  ecommerce/
  compliance/  records/  imports/  search/  reporting/
```

A feature folder holds `x.controller.ts`, `x.service.ts`, `x.repository.ts`, `x.schemas.ts` (zod in/out), `x.module.ts`, `x.service.spec.ts` and `x.e2e-spec.ts`.

### 4.2 Request pipeline

helmet → CORS allowlist → request id → structured log → session auth (`@nestjs/authentication`) → company scope + RLS → throttler (Redis, per user and IP) → Zod validation → `@Can()` policy (`@nestjs/authorization`, with record context: department and owner) → `@nestjs/idempotency` (money writes) → handler (one DB transaction) → outbox → problem+json error filter.

### 4.3 How contexts interact

- **In-process:** a context calls another's **application service** interface, never its tables.
- **Ledger:** `finance.LedgerService.post(entry)` is the **only** way to write to the ledger. Real estate, e-commerce, events, operations and compliance all post through it in the same transaction.
- **Approvals:** `operations.ApprovalsEngine` serves every approval type:
  - Types: requisition, bill, payout, purchase-order, refund, stock-write-off, contract, price-change, tax-return, commission-adjustment.
  - It works through the rules, steps, limits, separation of duties and delegation.
  - It calls the owning context back through a registered `ApprovalSubjectHandler` (`onApproved` / `onRejected`).
- **Async:** domain events go into the outbox (`@nestjs/outbox`), then the worker delivers them via BullMQ. Uses: notifications, email/SMS, search indexing, reminders, report generation.

---

## 5. Data model (Postgres, Drizzle, one schema per context)

Conventions apply to every table:

- `id uuid v7 PK`, `company_id`, `created_at`, `updated_at`, `created_by`, `version int` (optimistic lock)
- soft delete only where undo is needed
- money in `bigint` whole RWF
- refs are unique per company (`REQ-2026-0066`)
- enums are Postgres enums matching the zod enums

| Schema        | Tables                                                                                                                                                                                                                                          |
| ------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `platform`    | companies, platform_users, impersonations                                                                                                                                                                                                       |
| `identity`    | users, roles (matrix json + limits), role_versions, sessions, login_events, trusted_devices, totp_secrets, backup_codes, delegations, access_requests, user_preferences, drafts, report_states                                                  |
| `org`         | company_profile, departments, number_formats, number_counters, tax_rate_versions, setup_state                                                                                                                                                   |
| `finance`     | ledger_accounts, accounts (bank/MoMo/cash), account_balances, journal_entries, journal_lines, transactions, invoices, invoice_lines, bills, bill_lines, budgets, budget_lines, bank_statement_lines, reconciliations, month_closes, close_tasks |
| `operations`  | requisitions, requisition_items, receipts, approval_rules, approval_rule_versions, approvals, approval_steps                                                                                                                                    |
| `real_estate` | landlords, properties, units, tenants, leases, rent_invoices, rent_payments, commissions, commission_rates, commission_adjustments, payouts, maintenance_tickets, deals, deal_payments                                                          |
| `events`      | events, ticket_types, ticket_sales, tickets, check_ins, event_budget_lines, event_tasks, venues                                                                                                                                                 |
| `ecommerce`   | suppliers, products, variants, stock_movements, stock_adjustments, customers, orders, order_lines, returns, return_lines, purchase_orders, purchase_order_lines                                                                                 |
| `compliance`  | tax_obligations, tax_returns, payroll_lines, wht_certificates, contracts, contract_versions                                                                                                                                                     |
| `records`     | documents, document_links, notifications, notification_prefs, comments, audit_events                                                                                                                                                            |
| `infra`       | idempotency_keys, outbox, import_jobs, import_rows, search_index, job_locks                                                                                                                                                                     |

**Key invariants, enforced in the DB as well as the code:**

- Journal entries balance (a deferred constraint trigger).
- Account balance updates use `SELECT … FOR UPDATE` on `account_balances`, in the same transaction as the journal.
- Closed periods: a trigger rejects journal lines dated in a locked month.
- Stock can't go negative unless the product allows it (a check in the same transaction as the movement).
- Audit events: append-only (no UPDATE/DELETE grants), plus a per-company SHA-256 hash chain written in the transaction (`prev_hash`, `hash`).
- Number counters: `UPDATE … RETURNING` in the transaction, so there are no gaps under concurrency.
- PII (national ID, phone): encrypted with pgcrypto, plus a blind-index column for exact lookup.

**Indexes:** every FK; `(company_id, status, created_at)` on lists; trigram on names and refs for search; partial indexes for open items (unpaid invoices, pending approvals).

**Seed:** the CLI script `pnpm db:seed --company demo` creates a full demo company. Its numbers are generated from the same deterministic data as today's `pec_web` seed, so screens look the same. It never runs in production.

---

## 6. API design

- **Base:** `/api/v1`. JSON. Money is sent as string digits. Dates are ISO-8601 UTC; the front end displays Africa/Kigali.
- **Errors:** RFC 9457 problem+json `{type,title,status,detail,code,errors[]}`, where `code` ∈ `invalid|forbidden|not-found|conflict|network`. This maps 1:1 onto `pec_web`'s `ApiError`.
- **Lists:** `?cursor&limit≤100&sort&` filters named exactly like the front end's URL state. The response is `{items,nextCursor,total?}`.
- **Writes:**
  - `Idempotency-Key` is required on the ≈45 money, stock and ledger commands listed in the catalog.
  - `If-Match: <version>` on edits.
  - State changes are command routes (`POST /requisitions/:ref/submit|approve|reject|pay|cancel`), never a generic PATCH of `status`.
- **Undo:** every demo "Undo" becomes a reversing command with a time window, e.g. `POST /finance/transactions/:ref/match/undo` (the demo used snapshot restore).
- **Read models:** dashboards, KPIs, aging, P&L, trial balance, balance sheet, statements, reconciliation suggestions, the budget view and the inbox are server endpoints, cached in Redis for 30–60 s and invalidated by outbox events.
- **Real-time:** a Server-Sent Events stream `GET /events/stream` pushes notification counts, approval badges and check-in sync. The front end falls back to polling.
- **Docs:** `@nestjs/swagger` builds the OpenAPI document from the zod schemas at `/docs` (outside production) and as a CI artifact.

**Endpoints per context** (full list with shapes in the catalog):

| Context           | Endpoints |
| ----------------- | --------- |
| Platform          | ≈10       |
| Identity & access | ≈52       |
| Org & setup       | ≈32       |
| Real estate       | ≈59       |
| Events            | ≈45       |
| E-commerce        | ≈52       |
| Operations        | ≈41       |
| Finance           | ≈52       |
| Compliance        | ≈31       |
| Records           | ≈14       |
| Imports           | ≈8        |
| Search            | 1         |
| Real-time         | 1         |
| **Total**         | **≈398**  |

---

## 7. Security design

| Topic         | Design                                                                                                                                                                                                                                         |
| ------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Sessions      | `@nestjs/authentication`. HttpOnly, Secure, SameSite=Lax cookie; session row in Postgres (revocable, shown in Profile → sessions); 12 h idle / 30 d absolute. Next.js rewrites `/api/*` to the server, so it's same-site                       |
| CSRF          | Double-submit token header on every non-GET                                                                                                                                                                                                    |
| Passwords     | scrypt (team default; argon2 possible, see §14); 12+ characters; breached-password check (k-anonymity)                                                                                                                                         |
| Lockout       | 5 failures lock the account for 15 min, plus throttling per IP and per account                                                                                                                                                                 |
| 2FA           | TOTP + 10 one-time backup codes. Required for ceo, system-admin, finance-manager and platform roles. Trusted device for 30 d. The demo's `MFA_ON=false` switch goes away                                                                       |
| Permissions   | `@nestjs/authorization` policies built from the company role matrix plus record context. Approval limits, no self-approval and the delegation lower-limit rule run server-side. Generated **authz matrix tests** (every endpoint × every role) |
| Tenancy       | Company scope in every repository, plus RLS                                                                                                                                                                                                    |
| Data          | PII encrypted; audit hash chain; logs redact secrets and PII; signed QR tickets (HMAC); presigned URLs valid 5 min                                                                                                                             |
| Inputs        | Zod on every body, param and query; body size limits; uploads checked by MIME sniffing and size, with a virus-scan hook                                                                                                                        |
| Outside calls | `@nestjs/resilience` timeouts, retries and circuit breaker; webhook signatures verified (`@nestjs/webhooks`)                                                                                                                                   |
| Dev-only      | The demo password and OTP, "View as", failure injection and "Reset demo data" exist only outside production, behind a seed flag                                                                                                                |
| Secrets       | Env only, validated at boot. No defaults for secrets in production                                                                                                                                                                             |

---

## 8. Front-end integration design (Part B)

Layered so that **components and pages don't change**:

| Layer              | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| ------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| HTTP               | New `src/data/http/client.ts`, an Axios instance:<br>• `baseURL '/api/v1'`, `withCredentials`<br>• request interceptor adds `x-request-id`, the CSRF header and the `Idempotency-Key` (one key per mutation, reused on retry)<br>• response interceptor handles 401 (one session refresh, otherwise redirect to `/sign-in?next=`), maps problem+json to `ApiError`, maps network errors to `ApiError('network')`, and turns money strings back into numbers |
| API functions      | `src/data/api/*.ts` keep their **exact exported signatures**; their bodies become Axios calls. The demo implementations move to `src/data/demo/*` behind `NEXT_PUBLIC_DATA_SOURCE=demo\|api` (the demo stays for design reviews only)                                                                                                                                                                                                                       |
| Hooks              | `useQuery` / `useMutation` keep their signatures, now backed by **TanStack Query**: query keys per resource, invalidation map per mutation, optimistic updates where the UI shows them today, retry only for reads                                                                                                                                                                                                                                          |
| Selectors          | Server read models become query hooks. Pure view logic stays. `selectors/search.ts` becomes `GET /search`                                                                                                                                                                                                                                                                                                                                                   |
| Session            | `SessionProvider` loads `GET /me` (user, company, effective permissions, preferences, delegations). `useCan`/`<Can>` use the server-sent permissions; the server still decides                                                                                                                                                                                                                                                                              |
| Organisms          | DataTable: server cursor pagination, sort and filter. Combobox/PartyPicker: remote search. UploadDropzone: presigned upload. CommandPalette: server search. Notification bell: SSE                                                                                                                                                                                                                                                                          |
| Offline            | The receipt queue (IndexedDB) and check-in sync replay to the same idempotent endpoints                                                                                                                                                                                                                                                                                                                                                                     |
| Undo               | `toastUndo` calls the server's reversing command                                                                                                                                                                                                                                                                                                                                                                                                            |
| Routes             | Next `rewrites` to the API. Server-side permission redirect in layouts using `GET /me` with the forwarded cookie. Prefetch on hover via TanStack Query                                                                                                                                                                                                                                                                                                      |
| Removing demo data | In production builds, nothing imports `src/data/demo`, `src/data/seed` or `src/data/db.ts`; a lint rule plus a build check enforce it. The dev menu's demo tools only appear in demo mode                                                                                                                                                                                                                                                                   |

Connect order (atoms → routes):

1. **Atoms and molecules:** no data, so nothing to change. Check only that loading, empty and error states accept the real error shapes.
2. **Organisms:** the data-driven ones listed above.
3. **Sections:** swap one module at a time.
4. **Routes:** guards and prefetch.

---

## 9. Phases and agents

### Part A: back end

Every phase is done when:

- unit tests pass (rules) and integration tests pass on real Postgres and Redis (Testcontainers)
- e2e tests (supertest) pass for every endpoint, covering the happy path, 400, 401, 403 per role, 404 and 409
- the OpenAPI document is generated with no drift from the contracts
- `pnpm check` is green
- a review agent has ticked every catalog row for that phase

| Phase                            | Scope                                                                                                                                                                                                                                                                                                                                                                                   | Runs                   |
| -------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------- |
| **A0 Foundation**                | `app.setup.ts`; Zod pipe; problem+json; request id; logger; `@nestjs/config`; Redis; throttler on Redis; terminus health/ready; observability; docker compose (postgres, redis, minio); Drizzle schemas folder + migrations as a release step; shared money/ids/clock/pagination; Testcontainers harness; GitHub Actions CI (lint, typecheck, unit, integration, e2e, OpenAPI artifact) | 1 agent                |
| **A1 Contracts**                 | New repo `pec_contracts`: zod domain schemas, DTOs, permission matrix + `check()`, pure rules (money, VAT, PAYE/RSSB, receipts, import normalisers). The clock becomes a parameter. Added as a git submodule to both apps                                                                                                                                                               | 1 agent                |
| **A2 Identity & platform**       | Companies, tenancy + RLS, platform users, impersonation; sign-in, sessions, CSRF, lockout, TOTP + backup codes, trusted devices, reset, invite; users, roles matrix + versions, delegation, access requests, preferences, drafts/report state; `@Can` policies; `GET /me`                                                                                                               | 1 agent                |
| **A3 Shared services**           | Audit chain; outbox + worker relay; idempotency; numbering; storage; notifications (in-app, mail, SMS adapter) + preferences; comments; **ApprovalsEngine**; search indexer; SSE stream; outside-provider adapters with dev mocks                                                                                                                                                       | 1 agent                |
| **A4 Org & setup**               | Company profile, departments, number formats, tax rate versions, setup wizard                                                                                                                                                                                                                                                                                                           | parallel with A5       |
| **A5 Finance core**              | Ledger + LedgerService, chart of accounts, accounts, transfers (fees), transactions, invoices (EBM), bills, budgets, bank statements + reconciliation, month close + lock, reports                                                                                                                                                                                                      | parallel with A4       |
| **A6 Operations**                | Requisitions, approvals inbox and decisions (all types), pay, receipts (OCR adapter, EBM/TIN/VAT checks), reconcile, reminders, home dashboards                                                                                                                                                                                                                                         | ⎫                      |
| **A7 Real estate**               | Properties, units, leases, rent invoices + payments (MoMo), tenants, landlords, statements, payouts, commissions + rates + adjustments, maintenance, deals + buyer funds                                                                                                                                                                                                                | ⎪                      |
| **A8 Events**                    | Events, ticket types, box office, signed tickets, check-in offline sync + conflicts, budgets, tasks, close report                                                                                                                                                                                                                                                                       | ⎬ 5 agents in parallel |
| **A9 E-commerce**                | Products, variants, stock movements, orders (MoMo, by-invoice → Finance invoice), fulfilment, returns/refunds, POs → bills, customers, suppliers, payment links                                                                                                                                                                                                                         | ⎪                      |
| **A10 Compliance**               | VAT return, PAYE/RSSB from payroll lines, WHT + certificates, tax-return approval + payment, contracts (+ approval, renewal, notices, versions)                                                                                                                                                                                                                                         | ⎭                      |
| **A11 Records, imports, search** | Documents + retention, notifications feed, scoped audit-log API + verify, imports (CSV/XLSX in the worker, map/check/run, 24 h undo), global search                                                                                                                                                                                                                                     | 2 agents               |
| **A12 Jobs & data**              | Scheduled jobs: late fees, approval reminders + escalation, receipt chasers, contract notices, tax deadlines, report schedules, digests, nightly audit verify, idempotency/outbox cleanup. Demo seed script                                                                                                                                                                             | 1 agent                |

### Part B: front end

| Phase                      | Scope                                                                                                                                                                                                                                                      | Runs                                |
| -------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| **B0 Client foundation**   | `axios`, `@tanstack/react-query`; HTTP client; error mapping; hooks on TanStack Query; data-source switch; demo moved to `src/data/demo`; Next rewrites; `GET /me` session; CSRF bootstrap                                                                 | 1 agent                             |
| **B1 Data organisms**      | DataTable server mode, remote pickers, presigned upload, server search, SSE bell/badges                                                                                                                                                                    | 1 agent                             |
| **B2 Auth & people**       | Sign-in, 2FA, reset, invite, profile, sessions, users, roles, delegation                                                                                                                                                                                   | 1 agent                             |
| **B3–B9 Modules**          | Org/setup · Finance · Operations · Real estate · Events · E-commerce · Compliance + records + imports + search. Each phase swaps its `data/api/<module>.ts`, removes that module's demo paths and runs its flows from `flow-audit.md` against the real API | 4 agents at a time, one module each |
| **B10 Demo removal & e2e** | Build check that production imports no demo data; Playwright journeys per role against a seeded API; final design pass at 390/1024/1440                                                                                                                    | 1 agent + reviewer                  |

### Part C: hardening and shipping

| Phase              | Scope                                                                                                                                                                                                                  |
| ------------------ | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **C1 Performance** | k6 scenarios (mixed read/write, payment race, month close) to the §1 targets; fix slow queries (EXPLAIN), add indexes and caches. After the load test the ledger must still balance                                    |
| **C2 Security**    | Authz matrix all green; ZAP baseline scan; dependency audit; secret scan; rate limits verified                                                                                                                         |
| **C3 Delivery**    | Dockerfiles (api, worker, web); release pipeline: migrate → deploy api/worker → deploy web; environment docs; backup + point-in-time restore runbook; dashboards and alerts (error rate, p95, queue depth, outbox lag) |

### Supervision

The main session is the architect and owns:

- phase order and folder ownership
- the shared foundation (A0–A3, B0–B1, which run in sequence)
- the decision log

For each phase:

- **Builder agents** own only their module folder, schema and `data/api` file. A shared-code change is requested from the architect.
- **Review agents**, which never wrote that code, check the phase against the catalog rows, the rules in §3 and the flow audit, and send work back until clean.
- **Fixed gates:** build first, then the completeness check against the catalog, then tests, lint and build. This is your order from earlier.

---

## 10. Dependencies (exact versions pinned at install)

**pec_server** (first-party first, per AGENTS.md):

- **Nest packages:**
  - auth and access: `@nestjs/authentication`, `@nestjs/authorization`, `@nestjs/throttler`
  - setup and health: `@nestjs/config`, `@nestjs/terminus`
  - jobs and coordination: `@nestjs/bullmq` + `bullmq`, `@nestjs/schedule`, `@nestjs/locks`
  - reliability: `@nestjs/idempotency`, `@nestjs/outbox`, `@nestjs/resilience`
  - files, mail and integration: `@nestjs/storage`, `@nestjs/mail`, `@nestjs/webhooks`, `@nestjs/event-emitter`
  - already installed: `@nestjs/swagger`
- **Other:** `ioredis` (if needed), observability (`@nestjs/observe` or OpenTelemetry, see §14), `otplib` (only if the auth package lacks TOTP), `read-excel-file`
- **Testing:** `@testcontainers/postgresql`, `@testcontainers/redis`, `supertest`
- **Tools:** k6

**pec_web:** `axios`, `@tanstack/react-query` (+ devtools in dev), `@playwright/test` (dev).

**pec_contracts:** `zod` only.

---

## 11. Testing strategy

| Level       | Tool                    | Must cover                                                                                                                                                           |
| ----------- | ----------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Unit        | Vitest                  | Pure rules, permission checks, approval routing, numbering formats, tax maths                                                                                        |
| Integration | Vitest + Testcontainers | Transactions, row locks (**two payments racing one invoice**), period lock trigger, idempotent replay, outbox delivery, audit chain, RLS isolation between companies |
| API e2e     | supertest               | Every endpoint; generated authz matrix (endpoint × role)                                                                                                             |
| Contract    | OpenAPI drift           | Server responses match `pec_contracts`                                                                                                                               |
| Web         | node tests + Playwright | Each role's journeys from `flow-audit.md` against the real API                                                                                                       |
| Load        | k6                      | §1 targets; zero errors; ledger balanced afterwards                                                                                                                  |
| Security    | ZAP, audit, secret scan | No unguarded route; no secret in logs                                                                                                                                |

---

## 12. Automation

- **CI on every PR:**
  - pec_server: lint, typecheck, unit, integration (containers), e2e, OpenAPI artifact + drift check
  - pec_web: lint, typecheck, tests, build, Playwright smoke
- **Fast local loop**, same as pec_web now: cached lint, incremental `tsc`, Vitest watch, `docker compose up` for infra.
- **Database:** `pnpm db:generate` (Drizzle migrations), `pnpm db:migrate` (release step), `pnpm db:seed --company demo` (dev only).
- **Releases:** tag → build images → migrate → roll out api and worker → roll out web.

---

## 13. Done means

1. Every catalog endpoint is implemented, documented and tested; the authz matrix is green.
2. The front end runs on `NEXT_PUBLIC_DATA_SOURCE=api` with no demo data in the production bundle.
3. Every journey in `flow-audit.md` passes in Playwright for its roles.
4. k6 targets are met and the ledger balances afterwards.
5. Security checks are clean, and the runbooks and dashboards exist.

---

## 14. Decisions for you (default used if you don't answer)

1. **Password hashing:** scrypt (team skills) or argon2. _Default: scrypt._
2. **Shared contracts:** git submodule now, published package before production. _Default: yes._
3. **Observability:** OpenTelemetry (vendor-neutral) or `@nestjs/observe`. _Default: OpenTelemetry._
4. **Multi-company with a platform owner from day one.** _Default: yes._
5. **Platform console UI:** needs a design. _Default: API now, screen after you design it._
6. **Real providers** (RRA EBM/TIN, MoMo/Airtel, SMS, email, bank feeds) need accounts and credentials. _Default: adapters + dev mocks now._
7. **Hosting target**, which shapes C3. _Default: containers (any provider), managed Postgres and Redis._

---

## 15. Risks

- **Young packages:** `drizzle-orm` is a release candidate, `@nestjs/drizzle` is 0.0.x, and several new Nest packages are involved. Pin exact versions and wrap them behind our own interfaces.
- **Size:** about 398 endpoints. Foundation phases must finish before the parallel ones start, with strict folder ownership.
- **Legal rates** (PAYE, RSSB, VAT, WHT, penalties): Finance must confirm them. They are stored as versioned data.
- **Changed behaviour:** demo behaviours a real system must do differently (snapshot undo, client-side audit, demo sign-in) are redesigned, so a few UI messages may change.
- **Unproven performance:** the performance numbers stay hypotheses until C1 runs.
