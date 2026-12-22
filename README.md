# pec_server

PEC API: NestJS 12 (ESM, strict TypeScript) on the Node adapter, PostgreSQL through Drizzle.

```bash
pnpm install
cp .env.example .env      # then set DATABASE_URL port to 5436 (docker-compose)
pnpm db:up                # Postgres 17 in Docker on localhost:5436
pnpm start:dev            # http://localhost:4000 · docs at /docs
pnpm check                # lint + typecheck + unit tests
pnpm test:e2e             # needs the database running
pnpm build && pnpm start:prod
```

| Path                | What                                                                                                             |
| ------------------- | ---------------------------------------------------------------------------------------------------------------- |
| `src/main.ts`       | Node adapter, helmet, CORS, `/api` prefix, Swagger, shutdown hooks, keep-alive timeouts, JSON logs in production |
| `src/config/env.ts` | Environment schema (Zod): the app refuses to boot on bad config                                                  |
| `src/database/`     | Drizzle + `pg` pool (`@InjectDrizzle() db: Database`); tables in `schema.ts`                                     |
| `src/health/`       | `GET /health` (liveness), `GET /ready` (database check, 503 while shutting down)                                 |
| `drizzle.config.ts` | `pnpm db:generate` → SQL migrations in `drizzle/`, `pnpm db:migrate` applies them                                |

Rate limiting is global (100 requests/min per IP by default). Read `AGENTS.md` before using Nest APIs: this version is newer than most examples online.
