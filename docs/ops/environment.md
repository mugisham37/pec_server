# Environment variables (API and worker)

Source of truth: `src/config/env.ts`. Invalid or missing values stop the process at boot. Set them as platform secrets, never in the image. The migration step needs only `DATABASE_URL`.

| Variable | Production | Default | Meaning |
|---|---|---|---|
| `NODE_ENV` | required: `production` | `development` | Enforces secrets, JSON logs, disables Swagger; mock providers refuse to run. The image sets it. |
| `PORT` | optional | `4000` | API listen port |
| `DATABASE_URL` | required | none | `postgres://` or `postgresql://`; add `?sslmode=require` for managed Postgres |
| `DATABASE_POOL_MAX` | optional | `10` | Pool size per process; keep instances x pool below the server's connection limit |
| `REDIS_URL` | required in practice | `redis://localhost:6382` | `redis://` or `rediss://`: queue, rate limits |
| `S3_ENDPOINT` | required in practice | `http://localhost:9020` | S3-compatible object storage (path-style) |
| `S3_REGION` | optional | `us-east-1` | |
| `S3_BUCKET` | optional | `pec` | Bucket must already exist and be private |
| `S3_ACCESS_KEY` | required (secret) | dev only | |
| `S3_SECRET_KEY` | required (secret) | dev only | |
| `SESSION_SECRET` | required (secret, 32+ chars) | dev only | Session secret |
| `CSRF_SECRET` | required (secret, 32+) | dev only | HMAC for the CSRF token |
| `PII_KEY` | required (secret, 32+) | dev only | Encrypts PII and TOTP secrets at rest. **Losing it loses that data.** |
| `TICKET_QR_SECRET` | required (secret, 32+) | dev only | Signs ticket QR codes. Changing it voids every printed QR. |
| `APP_ORIGIN` | required in practice | `http://localhost:3000` | Public origin of pec_web: CORS, CSRF origin checks, links in mail |
| `CORS_ORIGINS` | required in practice | console, site and admin localhost hosts | Comma-separated extra origins for CORS and origin checks. In production list the public site and platform console origins (the web app's `SITE_HOST` and `ADMIN_HOST`), e.g. `https://www.example.rw,https://admin.example.rw` |
| `TURNSTILE_SECRET` | required for public checkout | none (simulator) | Cloudflare Turnstile secret; checked on `POST /api/public/v1/queue/*`, `checkout/hold`, `checkout/orders`. pec_web needs `NEXT_PUBLIC_TURNSTILE_SITE_KEY` |
| `WEB_CONCURRENCY` | optional | CPU count | API processes started by `pnpm start:cluster` |
| `THROTTLE_LIMIT` | optional | `100` | Requests per minute per client IP and route: staff and account 1x, platform 2x, public 3x, webhooks 10x |
| `SWAGGER_ENABLED` | optional | `true` | `/docs`; always off when `NODE_ENV=production` |

First platform owner only (`pnpm db:owner`): `OWNER_EMAIL`, `OWNER_PASSWORD`.

## pec_web

| Variable | When | Meaning |
|---|---|---|
| `API_ORIGIN` | build **and** runtime | Where `/api/v1/*` is proxied. Baked into the rewrite at build; also read at runtime by the server guard. |
| `NEXT_PUBLIC_DATA_SOURCE` | build | `api` in production |

## Generating secrets

```sh
openssl rand -base64 48   # one per secret, different per environment
```

Keep `PII_KEY` and `TICKET_QR_SECRET` also in an offline, access-controlled backup.
| `TRUST_PROXY` | optional, default `loopback` | Proxy trust for client IP (rate limits). Set to the hop count (e.g. `1`) behind a load balancer. |
