# Environment variables (API and worker)

Source of truth: `src/config/env.ts`. Invalid or missing values stop the process at boot. Set them as platform secrets, never in the image. The migration step needs only `DATABASE_URL`.

| Variable | Production | Default | Meaning |
|---|---|---|---|
| `NODE_ENV` | required: `production` | `development` | Enforces secrets, JSON logs, disables Swagger and seed; mock providers refuse to run. The image sets it. |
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
| `CORS_ORIGINS` | optional | `http://localhost:3000` | Comma-separated extra origins; set it in production (do not leave localhost) |
| `THROTTLE_LIMIT` | optional | `100` | Requests per minute per client IP |
| `SWAGGER_ENABLED` | optional | `true` | `/docs`; always off when `NODE_ENV=production` |

Seeding only (never production): `SEED_OWNER_EMAIL`, `SEED_OWNER_PASSWORD`, `SEED_DEMO_PASSWORD`.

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
