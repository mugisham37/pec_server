# Wave 4: data layer

## Built
- OpenAPI response schemas for every route: `shared/openapi-infer.ts` reads each controller method's TypeScript return type during `pnpm openapi:emit` (`@Returns` still wins). Only SSE, void and two file downloads have none. `gen:api` needs `DATABASE_URL` and `REDIS_URL`.
- `data/public/*` and `data/account` take their types from `openapi.gen.ts`.
- `GET /api/v1/approvals/context?screen=home|inbox|requisition|rules&id=`: each screen loads its own collections; the 300/200 caps are gone (decided history is 90 days plus the record asked for).
- `GET /users`: `role`, `department` (comma lists, `all` = company-wide), `slug`, `counts` on the first page. `GET /tax-returns`: `type` list, `q`, `dueWithin`, `documents`, `counts`. Users screen and tax register are server-paged.
- Saved views and "Download selected" on the real estate, events and shop lists (the shop console screens now use `DataTable`); rental registers have a whole-list download. Bulk reminders already existed on arrears and tenants.
- Calendar: deliveries source returns `[]` without shop access.
- Editing the profile from the account now updates the tenant, customer, landlord and supplier rows (`parties/registers.ts`). The registers have no edit endpoints, so there is no register-to-party path to add.

## Checks
Server `pnpm test` (156) and e2e (60; `shared-v2` rerun after a fix to its new test), web `pnpm test` (118), `tsc`, `build` passed. Web lint: the 4 errors are in `e2e/helpers.ts`; server `tsc`: errors only in `test/browser-fixture.ts` (both another agent's).

## Not done
- `src/data/contracts` is still there and `data/remote/*` still maps untyped rows. The contracts describe the mapped view models (numbers, cleaned nulls, joined names), not the wire, so replacing them is a per-module rewrite of about 14,800 lines of types plus the mappers, not a swap. The generated wire types for it now exist.
- Rental registers have no saved views (they have no filters); event ops record screens were not changed.
- The new screens were not clicked through in a browser.

## Drift the generated types showed (not fixed)
- `GET /api/public/v1/legal/:slug` does not exist on the server; the site's legal page calls it.
- The public ticket has no `seat`, though the ticket page prints it.
- Public listing rows are typed `any` on the server (title, district, bedrooms and others).
