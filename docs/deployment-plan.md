# PEC deployment plan — Railway + Cloudflare (v2)

Status: **plan only**; implementation starts on go-ahead. Date: 2026-12-23.
Logins (Railway MCP, Cloudflare MCP, GitHub token) can happen later — every step below names the tool that does it.

Goals, in order:

1. **Fast for many users** — read traffic served from Cloudflare's edge; only writes and private data reach Railway.
2. **Cheap when idle** — no visitors ≈ only the database's idle cost; compute that isn't used isn't billed.
3. **Grows on demand** — more load = more vertical CPU/RAM automatically, more replicas with one MCP call.
4. **Each platform does what it's best at.**

---

## 1. Who does what

| Job                                                   | Cloudflare (edge, pay-per-request, global)                     | Railway (containers, pay-per-second usage) |
| ----------------------------------------------------- | -------------------------------------------------------------- | ------------------------------------------ |
| DNS, TLS, HTTP/3, DDoS                                | ✅                                                             | —                                          |
| CDN for pages, JS/CSS, images                         | ✅ Cache Rules + Tiered Cache                                  | —                                          |
| Firewall, bot defense, rate limits                    | ✅ WAF, Turnstile, Rate Limiting                               | app throttler as 2nd line                  |
| File storage (photos, PDFs, uploads)                  | ✅ **R2** (no egress fees)                                     | —                                          |
| Image resize/format (WebP/AVIF)                       | ✅ Image Transformations on R2 URLs                            | Next image optimizer off                   |
| PDF rendering (invoices, tickets, contracts)          | ✅ **Browser Rendering** (pay per use)                         | Chromium removed from image                |
| Cached public read API (catalog, listings, events)    | ✅ **Worker `pec-edge`** + KV/Cache API                        | origin of truth                            |
| Scheduled triggers (billing, reminders)               | ✅ **Cron Triggers** wake Railway                              | jobs execute here                          |
| Inbound email                                         | ✅ Email Routing                                               | —                                          |
| AI (translate rw/fr, describe products, OCR receipts) | ✅ **Workers AI** via **AI Gateway** (cache, rate limit, logs) | calls it over HTTPS                        |
| Web app SSR (Next.js)                                 | —                                                              | ✅ `web` service                           |
| Business API (NestJS, ledger, RLS)                    | —                                                              | ✅ `api` service                           |
| Background jobs (outbox, BullMQ, audit chain)         | —                                                              | ✅ `worker` service                        |
| Postgres 17                                           | —                                                              | ✅ Railway Postgres                        |
| Redis (queues, cache bus)                             | —                                                              | ✅ Railway Redis                           |
| Preview environments per PR                           | —                                                              | ✅ Railway PR environments                 |

Why not run Next.js or NestJS on Workers: NestJS uses Node TCP Postgres, BullMQ, RLS transactions; Next.js is required on Railway by the brief. Edge handles the _reads_, Railway the _logic_.

---

## 2. Architecture

```
                         ┌──────────────── Cloudflare ─────────────────┐
Browser/phone ─HTTPS──►  │ DNS · TLS · WAF · Rate limit · Turnstile    │
                         │                                              │
  www./app./admin. ────► │ Cache Rules ──miss──► Railway web (Next.js)  │
  api.  ─────────────►   │ Worker pec-edge:                             │
                         │   GET /api/public/v1/* → Cache/KV ─miss─► api│
                         │   everything else      → pass-through ──► api│
  files. ────────────►   │ R2 bucket + Image Transformations           │
                         │ Cron Triggers ──signed POST──► api /internal │
                         │ Browser Rendering ◄── api (PDF requests)     │
                         │ AI Gateway → Workers AI ◄── api              │
                         └──────────────────────────────────────────────┘
Railway project "pec" (europe-west4), private network *.railway.internal:
   web ──/api rewrite──► api ──► pgbouncer ──► postgres
                          │   └► redis ◄── worker
                          └ pre-deploy: node migrate.mjs (direct DB)
```

Hosts: `www.<domain>` public site + account, `app.<domain>` staff console, `admin.<domain>` platform owner, `api.<domain>` API + webhooks, `files.<domain>` R2.

---

## 3. Cost model — pay for use, near-zero when idle

Railway bills **per second of actual CPU and RAM used**, not per instance size; Cloudflare bills per request, with generous free tiers.

| Component                        | Idle (no visitors)                   | Busy                         | How idle cost is minimised                         |
| -------------------------------- | ------------------------------------ | ---------------------------- | -------------------------------------------------- |
| Cloudflare DNS/CDN/WAF/Turnstile | $0                                   | $0 (Free plan)               | —                                                  |
| Worker `pec-edge`, Cron Triggers | $0 (free 100k req/day)               | $5/mo Workers Paid past that | —                                                  |
| R2                               | ~$0 (10 GB free)                     | $0.015/GB, $0 egress         | images cached at edge                              |
| Browser Rendering                | $0                                   | per browser-second           | only when a PDF is printed                         |
| Workers AI / AI Gateway          | $0                                   | per neuron (10k/day free)    | AI Gateway caching                                 |
| Railway `web`                    | **$0 — Serverless (sleeps)**         | usage                        | Cloudflare serves cached pages even while asleep   |
| Railway `api`                    | **~$0 — Serverless (sleeps)**        | usage                        | edge Worker answers cached reads without waking it |
| Railway `worker`                 | **$0 — Serverless (sleeps)**         | usage                        | woken by api/cron instead of polling (see §5.3)    |
| Postgres                         | ~$3–5 (RAM of a small idle DB)       | usage                        | the one always-on piece                            |
| Redis                            | ~$1–2                                | usage                        | small, `noeviction`                                |
| Railway plan                     | $5 Hobby (incl. $5 usage) or $20 Pro |                              | Pro needed for replicas >1 and more RAM            |

**Estimated:** idle ≈ **$5–25/mo total**; moderate traffic ≈ $40–80; heavy traffic scales linearly with usage.

Modes (one env var + one MCP call each):

- **`lean`** (launch/default): all three Railway apps Serverless, 1 replica, vertical autoscale. Cold start ~2–5 s on the first request after ~10 min idle, mostly hidden by edge cache.
- **`busy`** (campaign/event sale): Serverless off on `api`+`web`, 2–4 replicas, warm. Switch with `railway update_service` / `scale_service`.

Railway has no automatic horizontal autoscaling; vertical scaling inside the plan's limits is automatic. Horizontal changes go through a GitHub Action `scale.yml` (manual dispatch or scheduled before known events) that calls the Railway API.

---

## 4. Railway set-up

Project `pec`, region `europe-west4` (closest to Kigali), environments `production`, `staging`, plus **PR environments** (auto-created per pull request, deleted on merge).

| Service     | Source                                            | Start / build                                          | Health       | Serverless | Resources cap |
| ----------- | ------------------------------------------------- | ------------------------------------------------------ | ------------ | ---------- | ------------- |
| `api`       | GitHub `mugisham37/pec_server` `main`, Dockerfile | `node dist/main.js`; **pre-deploy** `node migrate.mjs` | `/api/ready` | on (lean)  | 2 vCPU / 2 GB |
| `worker`    | same repo, same image                             | `node dist/worker.js`                                  | —            | on         | 1 vCPU / 1 GB |
| `web`       | GitHub `mugisham37/pec_web` `main`, Dockerfile    | `node server.js`                                       | `/`          | on (lean)  | 1 vCPU / 1 GB |
| `postgres`  | Railway Postgres 17 template                      | —                                                      | built-in     | off        | volume 5 GB+  |
| `pgbouncer` | Railway PgBouncer template                        | transaction pooling                                    | —            | off        | tiny          |
| `redis`     | Railway Redis                                     | `maxmemory-policy noeviction`                          | —            | off        | 256 MB        |

- Private networking for everything; public domains only on `api` and `web`.
- **Watch paths**: `pec_server` changes don't rebuild `web` and vice versa; `docs/**` changes don't deploy.
- Variables via **reference variables** (`${{postgres.DATABASE_URL}}`), never copied.
- Backups: Railway Postgres scheduled backups (daily + weekly) plus a weekly `pg_dump` to R2 (Cron Trigger → api → worker job).
- `start:cluster` not used; one Node process per container, replicas for scale.

---

## 5. Code changes (the rewrite list)

### 5.1 Server — deploy readiness

- [ ] `main.ts` + `worker.ts`: `app.enableShutdownHooks()`; on SIGTERM stop accepting, drain in-flight requests, close BullMQ workers, close DB pool.
- [ ] `env.ts`: `NODE_ENV=production` requires `S3_*`, `TURNSTILE_SECRET`, session secret, `INTERNAL_TOKEN`, `CF_*`; add `DATABASE_URL_DIRECT`, `S3_PUBLIC_URL`, `PDF_RENDERER=chromium|cloudflare`, `RUN_MODE=lean|busy`.
- [ ] `migrate.mjs` uses `DATABASE_URL_DIRECT` (PgBouncer transaction mode can't run migrations/advisory locks).
- [ ] DB pool `max` from env (default 10/process); keep `SET LOCAL` (transaction-scoped → PgBouncer-safe). Verify no session-level `SET`, `LISTEN` or prepared statements via the pooler (disable `prepare` in the driver).
- [ ] `TRUST_PROXY` + read client IP from `CF-Connecting-IP` for throttler and audit.
- [ ] Cookies: `Domain=.<domain>`, `Secure`, `HttpOnly`, `SameSite=Lax`; CSRF origin check against `CORS_ORIGINS`.
- [ ] Pino JSON logs with request id (`cf-ray`) → Railway log search.
- [ ] Dockerfile: drop `pnpm typecheck` (CI does it); remove Chromium when `PDF_RENDERER=cloudflare` (image ~400 MB smaller, faster cold starts).

### 5.2 Server — Cloudflare integrations

- [ ] **R2**: `S3_ENDPOINT=https://<account>.r2.cloudflarestorage.com`, `S3_REGION=auto`; public images via `files.<domain>`, private documents via presigned URLs (short expiry); test multipart upload. Migration script copies MinIO objects if any exist.
- [ ] **Browser Rendering**: new adapter in `src/shared/pdf/` calling Cloudflare's REST `/browser-rendering/pdf` with the same HTML; keep Chromium adapter for local dev (`PDF_RENDERER`).
- [ ] **Edge cache contract**: public GET endpoints send `Cache-Control: public, s-maxage=60, stale-while-revalidate=600` and `Cache-Tag: company:<id>,listing:<id>`; on writes the outbox job purges those tags via the Cloudflare API (purge by tag is on all plans now; versioned KV keys as backup).
- [ ] **Internal job endpoint** `POST /api/internal/jobs/:name` guarded by `INTERNAL_TOKEN` (HMAC + timestamp) for Cron Triggers.
- [ ] **AI**: `@nestjs/ai` provider pointing at AI Gateway (OpenAI-compatible endpoint, Workers AI models). First uses: translate listing/product text en↔rw/fr, draft product descriptions, receipt OCR for expenses. Behind feature flag per company.

### 5.3 Server — idle-friendly worker

BullMQ workers keep a blocking Redis connection open, so a sleeping worker never wakes and a polling one never sleeps. Change:

- [ ] Repeatable schedulers (`schedules.ts`, outbox cleanup `every: 3_600_000`) move to **Cloudflare Cron Triggers** calling `/api/internal/jobs/:name`, which enqueues the job.
- [ ] api, after enqueueing (outbox flush), pings `worker.railway.internal/wake` (private HTTP), waking a sleeping worker; worker exits its BullMQ loop and lets itself sleep after N minutes of empty queues (`drainDelay`, then close connections).
- [ ] In `busy` mode the worker simply stays up.
- [ ] Test: enqueue while worker asleep → job completes within cold-start time.

### 5.4 Web (`pec_web`)

- [ ] `API_ORIGIN=http://api.railway.internal:4000` as build arg (rewrites use the private network; no public hop).
- [ ] `SITE_HOST=www.<domain>`, `ADMIN_HOST=admin.<domain>`; others → console.
- [ ] `images.loader` = Cloudflare Image Transformations (`/cdn-cgi/image/...`) — Next's optimizer disabled → less CPU on Railway.
- [ ] Public site pages: `cacheLife` / `revalidate` so Cloudflare can cache HTML (`s-maxage`); console/admin/account: `private, no-store`.
- [ ] Multi-company site fix from stash, or `NEXT_PUBLIC_COMPANY_SLUG` per deployment.
- [ ] Turnstile site key env; CSP allows `challenges.cloudflare.com`, `files.<domain>`.
- [ ] Field PWA service worker: cache-bust on deploy (`BUILD_ID`).

### 5.5 Edge Worker `pec-edge` (new small repo folder `pec_server/edge/`, Wrangler)

- Route `api.<domain>/*`.
- `GET /api/public/v1/*` (catalog, listings, events, legal): Cache API → KV (versioned) → origin; `stale-while-revalidate` so users never wait on a cold api.
- Everything else: pass-through with `CF-Connecting-IP` preserved.
- `/api/hooks/*` pass-through, no caching, no bot challenge.
- Cron Triggers: billing (daily 01:00 Kigali), reminders (hourly), audit chain, backups (weekly), outbox cleanup (hourly).
- Bindings: KV `PUBLIC_CACHE`, secret `INTERNAL_TOKEN`, var `ORIGIN`.
- Unit tests with Vitest + `@cloudflare/vitest-pool-workers`.

---

## 6. Cloudflare set-up (via Cloudflare MCP / API)

1. Zone `<domain>` (D1). SSL **Full (strict)**, Always HTTPS, HTTP/3, TLS 1.2+, HSTS.
2. DNS (proxied): `www`, `app`, `admin` → Railway `web` target; `api` → Railway `api` target (+ Worker route); `files` → R2 custom domain. Railway TXT verification records.
3. **Cache Rules**: `/_next/static/*` + `files.*` 1 year; `www.*` HTML respect origin; bypass `app.*`, `admin.*`, cookies `pec_session`/`pec_account`. **Tiered Cache** on.
4. **WAF**: Free managed rules; custom rules — block non-GET to `/api/public/*` without Turnstile token header; `admin.*` challenge outside Rwanda (optional); skip rules for `/api/hooks/*` from provider IPs.
5. **Rate limiting**: `/api/*/auth/*` 10/min/IP; `/api/public/*` 300/min/IP.
6. **Turnstile** widget → keys to api/web.
7. **R2**: buckets `pec-prod`, `pec-staging`; CORS for presigned uploads from `www`/`app`; scoped API token.
8. **Browser Rendering** + **AI Gateway** `pec`; API token with only those permissions.
9. **Email**: Routing `support@`, `billing@` → owner mailbox; Resend SPF/DKIM/DMARC records for sending.
10. Health check on `api.<domain>/api/health` with email alert.

---

## 7. GitHub, tokens and MCP

| Tool                   | Used for                                                                                          | Token/scope (you create, stored only in the tool/secret, never in git or chat)                                                         |
| ---------------------- | ------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------- |
| Railway MCP            | create project/services/vars/domains, deploy, logs, metrics, scale                                | Railway login (you, later)                                                                                                             |
| Cloudflare MCP         | zone, DNS, rules, R2, Worker, Turnstile, AI Gateway                                               | Cloudflare login on the **right account** (D2)                                                                                         |
| GitHub token           | branch protection, Actions secrets, connect repos                                                 | fine-grained PAT: `pec_server`, `pec_web`; Contents R/W, Actions, Secrets, Administration (repo) — set via `gh auth login`, not pasted |
| GitHub Actions secrets | `RAILWAY_TOKEN` (project token), `CLOUDFLARE_API_TOKEN` (Workers deploy), `CLOUDFLARE_ACCOUNT_ID` |                                                                                                                                        |

Workflows:

- `ci.yml` (both repos): install → typecheck → lint → unit → (server) e2e with Postgres/Redis services → build. Required check on `main`.
- Railway **"Wait for CI"** → deploys only green commits. PR environments for previews.
- `edge.yml`: `wrangler deploy` on changes in `edge/`.
- `scale.yml`: manual/scheduled switch `lean` ↔ `busy`.
- Dependabot + `pnpm audit` weekly.

---

## 8. Variables

| Var                                                                                                                            | api         | worker | web | edge      |
| ------------------------------------------------------------------------------------------------------------------------------ | ----------- | ------ | --- | --------- |
| `DATABASE_URL` (pgbouncer)                                                                                                     | ✓           | ✓      |     |           |
| `DATABASE_URL_DIRECT`                                                                                                          | ✓ (migrate) |        |     |           |
| `REDIS_URL`                                                                                                                    | ✓           | ✓      |     |           |
| `S3_ENDPOINT/REGION/BUCKET/ACCESS_KEY/SECRET_KEY`, `S3_PUBLIC_URL`                                                             | ✓           | ✓      |     |           |
| `APP_ORIGIN`, `SITE_ORIGIN`, `CORS_ORIGINS`, `COOKIE_DOMAIN`, `TRUST_PROXY`                                                    | ✓           |        |     |           |
| `TURNSTILE_SECRET`, session secret, `INTERNAL_TOKEN`                                                                           | ✓           | ✓      |     | ✓ (token) |
| `PDF_RENDERER`, `CF_ACCOUNT_ID`, `CF_API_TOKEN`, `AI_GATEWAY_URL`                                                              | ✓           | ✓      |     |           |
| `RUN_MODE`, `WORKER_WAKE_URL`                                                                                                  | ✓           | ✓      |     |           |
| `API_ORIGIN`, `SITE_HOST`, `ADMIN_HOST`, `NEXT_PUBLIC_TURNSTILE_SITE_KEY`, `NEXT_PUBLIC_COMPANY_SLUG`, `NEXT_PUBLIC_FILES_URL` |             |        | ✓   |           |
| `ORIGIN`                                                                                                                       |             |        |     | ✓         |

Payment/tax/SMS provider keys stay **per company in `provider_settings`** (DB, encrypted), not env.
`.env.example` updated to this list (you commit it; I can't read `.env*`).

---

## 9. Implementation order (on go-ahead)

1. **Code** (§5.1–5.5) on a branch, with tests; finish stash items (D5). CI workflows added.
2. **Staging**: Railway env + Cloudflare staging subdomains (`*.staging.<domain>`), R2 staging bucket, deploy, smoke.
3. **Load test** on staging (`load/` k6 scripts) through Cloudflare: target ≥1,000 req/s mixed (public reads mostly edge-served) and p95 < 300 ms for writes at 4 api replicas; tune pool sizes, replicas.
4. **Production**: create services → pre-deploy migrations → `pnpm db:owner` once via Railway shell → domains + DNS → WAF/cache rules → Cron Triggers → smoke.
5. **Go live in `lean` mode**; one company first with live MoMo/Airtel/RRA keys; others follow.

Smoke checklist: health/ready · admin login · create company · upload image (R2 + resize) · print invoice PDF (Browser Rendering) · simulated MoMo pay → webhook → ledger · ticket sale · scheduled billing via Cron Trigger · worker wakes from sleep · cache HIT on public catalog (`cf-cache-status`).

---

## 10. Operations

- **Monitoring**: Railway metrics + usage alerts (budget cap in Railway settings so a spike can't run away); Cloudflare analytics; Health Check alerts; Sentry free tier for api/worker/web (optional).
- **Rollback**: Railway redeploy previous deployment; edge Worker `wrangler rollback`; migrations expand→contract only, so the previous release always runs on the new schema.
- **Backups/restore**: drill restore to staging before launch, then quarterly.
- **Security**: 2FA on Railway/Cloudflare/GitHub; least-privilege tokens; owner password rotated after bootstrap; secrets only in Railway/Cloudflare/GitHub secrets.

---

## 11. Decisions (defaults used if you don't answer)

| #   | Decision                                     | Default                                                           |
| --- | -------------------------------------------- | ----------------------------------------------------------------- |
| D1  | Domain                                       | one you name; else `ozufy.com` / others in the Cloudflare account |
| D2  | Cloudflare account belongs to digisirwanda@… | you log into the right account before step 2                      |
| D3  | Storage                                      | R2                                                                |
| D4  | Region                                       | europe-west4                                                      |
| D5  | Stashed unfinished work                      | finish + test before deploy                                       |
| D6  | Railway plan                                 | Pro ($20) for replicas and budget alerts                          |
| D7  | AI features at launch                        | gateway wired, features flagged off                               |

## 12. Risks

- Cold starts in `lean` mode (2–5 s for an uncached request after idle). Mitigation: edge cache + `busy` mode for events.
- Worker wake mechanism is new code — the only part that can lose time on jobs; covered by tests and a 15-min Cron safety ping.
- Live payment/tax providers untested.
- 1,000 req/s target unproven until the staging load test.

---

## 13. As deployed (2026-12-23)

Railway project `pec` (workspace MUGISHA MOSES), environment `production`, all in EU West:

| Service | Source | URL / host | Notes |
|---|---|---|---|
| api | `pec_server` main, Dockerfile | https://api-production-0338cad4.up.railway.app | pre-deploy `sh -c 'node migrate.mjs && node dist/database/seed/owner.js'`; health `/ready` |
| worker | `pec_server` main, Dockerfile | private | `node dist/worker.js`, health on :8080, Chromium for PDFs |
| web | `pec_web` main, Dockerfile | https://web-production-4d54552b.up.railway.app (console) | `API_ORIGIN=http://api.railway.internal:4000`; app sleeping on |
| Postgres 18, Redis | Railway templates | private only | |

Cloudflare account `Mugisham505@gmail.com's Account`:
- Workers `pec-site` → https://pec-site.mugisham505.workers.dev (public site + account) and `pec-admin` → https://pec-admin.mugisham505.workers.dev (platform owner). Source `edge/front.js`; they forward to `web` with `x-pec-host`. Replace with DNS routes once a domain exists.
- R2 bucket `pec-files` (WEUR) + bucket-scoped S3 token; CORS for the three hosts.
- Turnstile widget `pec` (hosts above + localhost).
- AI Gateway `pec`; token `pec-api-edge` (Browser Rendering, Workers AI, AI Gateway run) set as `CF_API_TOKEN`.

Secrets are generated by Railway (`${{secret()}}`) or Cloudflare and live only there. Owner login: `OWNER_EMAIL` / `OWNER_PASSWORD` in the api service variables; MFA enrolment is required on first sign-in.

### Waiting on a domain
DNS + custom domains on web/api, SSL Full (strict), cache rules, WAF + rate-limit rules, Email Routing/Sending (DKIM/SPF), health checks, R2 public `files.` host. Steps: add zone → `generate_domain` with the custom hosts → CNAMEs proxied → set `SITE_HOST`, `ADMIN_HOST`, `APP_ORIGIN`, `SITE_ORIGIN`, `CORS_ORIGINS` → add hosts to Turnstile + R2 CORS → delete `pec-site`/`pec-admin`.

### Not yet done (code)
- Browser Rendering PDF adapter and AI features (`CF_*` vars are in place; Chromium is used meanwhile).
- Cron Triggers + worker wake so `worker` can sleep (it runs always-on now, smallest size).
- Platform-level mail is `LogMailTransport` (company mail goes through per-company providers).
- Stashed fixes (legal pages endpoint → 404 today, seat, box-office cap, multi-company site).

### Dashboard-only (no API in MCP)
Railway: Postgres backups schedule, usage/budget alerts, "Wait for CI" on api/worker/web. Cloudflare: spend limits.
