# Speed pass

Wall time on 8 cores, Node 23. The machine was shared with other builds (load 3-20), so read the ratios, not the digits.

| Script | Before | After |
|---|---|---|
| build (cold / warm) | 121 s / 250 s | 2 s |
| dev: start to /health | not measured (port still held by the previous run) | 3.3 s |
| dev: reload after one edit | 26-95 s (tsc watch) | 2.6-2.8 s |
| lint | 5-6 s | 3 s |
| typecheck (cold / warm) | 70 s / 5 s | 5-7 s |
| test (156) | 47 s | 8-10 s |
| test:e2e (60) | 316 s | 94 s |

- Build and dev use SWC (`nest-cli.json`). The build no longer type-checks; CI runs `pnpm typecheck` separately.
- `typecheck` uses `oxlint --type-check` (TypeScript 7 engine, marked experimental). `npx tsc --noEmit` still works.
- Shutdown waits 2 s only in production.
- Unit tests share module graphs (`isolate: false`): a spec that mocks modules or leaks globals must restore them.
- e2e runs 3 files at once, one Redis database per worker, and rebuilds the template only when `drizzle/` changes.
- Not done: most remaining e2e time is Postgres fsync on database create/drop. A test-only Postgres on tmpfs (or `fsync=off`) would remove it.
