# Verification: API e2e

`pnpm check` passes (lint warnings only, 73 unit tests). `pnpm test:e2e` passes (12 tests, about 30 s).

## Running it
`pnpm db:up`, then `pnpm test:e2e`. Each run drops, recreates and migrates `pec_test` and flushes Redis db 5, so dev data and a running API are untouched.
Files: `test/{global-setup,harness,flows.e2e-spec}.ts`, `vitest.config.e2e.ts`.

## Covered (in-process app, real sign-in, TOTP enrolment)
Requisition create to paid with idempotent replay and 409; two rent payments racing one lease; ticket sale and double check-in; shop order, stock, VAT on 2200, approved refund; locked month refuses an invoice; audit chain verify; stale If-Match; second company isolation (HTTP and RLS); authz matrix over every route read from the app.

## Fixed
- `src/shared/problem.filter.ts`: reused idempotency key answered 422 instead of 409 (the code is in the response body, not `errorCode`).
- `src/events/box-office.service.ts`: non-cash/cash sales failed when account slugs differ from the hard-coded ones (the seeded company); now falls back by account kind.
- `src/ecommerce/finance.gateway.ts`: Airtel money went to the first MoMo account (MTN) for the same reason; same fallback (`accountFor`, moved to `finance.shared.ts`).
- `src/shared/auth/access.guard.spec.ts`: stale after the guard became async (typecheck and 8 unit tests failed).

## Not covered
- The worker (outbox consumers, scheduled jobs, imports) and file storage.
- The matrix sends empty bodies on writes, so it proves access control and validation, not handler behaviour past validation. It skips `/me/*` for signed-in roles and `/events/stream`.
- By the permission matrix an accountant cannot record rent (needs real-estate create); confirm that is intended.
