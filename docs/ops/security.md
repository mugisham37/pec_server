# Security checks

| Check | Where |
|---|---|
| Authorization matrix, tenancy isolation | `pnpm test`, `pnpm test:e2e` |
| Dependency audit (prod, high+) | `pnpm security:audit`, every CI run |
| Secret scan (full history) | gitleaks in CI, `.gitleaks.toml` (allows dev placeholders only) |
| ZAP baseline | Actions > "ZAP baseline" > Run, with the **staging** URL. Scan the web origin and the API origin. Review every warning before release. |
| Rate limits | manual, below |

## Rate limits
Global: `THROTTLE_LIMIT` (default 100) per minute per IP, counted in Redis. `/api/v1/auth/*`: 10 per minute. `/health` and `/ready` are exempt. Per-account lockout applies to sign-in as well.

Verify on staging after each infrastructure change:

```sh
for i in $(seq 1 12); do curl -s -o /dev/null -w '%{http_code}\n' "$API/api/v1/auth/password/reset/x"; done   # ends in 429
```

Then repeat from a second network at the same time: it must **not** be limited. The API trusts `x-forwarded-for` only from loopback (`src/main.ts`), so behind a remote load balancer or the Next.js rewrite every client can share one IP and one bucket. Configure the trusted proxy for your topology before going live, and never trust the header from arbitrary sources.
