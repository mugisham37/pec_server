# V2 parties and party accounts (plan §5.1, §5.2)

## Built
- Tables (`database/schema/parties.ts`, in the `identity` PG schema so `infra.protect_tenant_tables()` covers RLS): parties, party_roles, party_contacts, party_addresses, consents, party_accounts, party_sessions, otp_codes.
- `party_id` (nullable FK) on real_estate.tenants/landlords, ecommerce.customers/suppliers, events.ticket_sales. Their create paths find-or-create a party (`parties/link.ts`); walk-in ticket buyers without phone/email get none.
- Staff `/api/v1/parties`: GET list (cursor, sort name|createdAt, q, role; total on first page), GET duplicates, POST merge, GET :id (timeline is an empty placeholder), POST, PATCH :id (If-Match required), POST :id/roles, DELETE :id/roles/:role, GET :id/export, POST :id/anonymise, POST :id/invite.
- Account `/api/account/v1/auth`: request-code, verify-code ({phone|email, code, name?, company?} or {token} from an invite), sign-out, me. Cookies `pec_account`, `pec_account_csrf`; writes send `x-csrf-token`.
- Permission module `parties`; audit group `people`.
- Backfill: build, then `pnpm db:backfill-parties`. Safe to re-run.

## For other agents / architect
- Account routes: `@AccountRoute()` on a controller declared as `api/account/v1/...`; `req.party`, `AccountContext.require()`, and `partyScope(table.partyId)` in every query. RLS only separates companies, not parties.
- `app.setup.ts`: global prefix now excludes `api/{*path}` (public, account, hooks, platform declare their full path).
- Comms: replace `{ provide: OtpSender, useClass: LogOtpSender }` in `parties.module.ts`.
- Migration to generate (then end with `SELECT infra.protect_tenant_tables();`), then run the backfill.
- Name any new FK to a party `party_id`: merge and export pick it up automatically.
- pec_web: copy of `domain/permissions.ts` needs the `parties` module; invite link targets `APP_ORIGIN/account/activate?invite=<token>` (page to build); sign-in sends `company` slug once there is more than one company.

## Left / limits
- Nothing was migrated, booted or run against a database; only tsc and unit tests.
- Editing a tenant/customer/landlord/supplier in its old screen does not update its party, and party edits do not flow back (until the old tables become views, §14).
- No password/passkey, device memory or per-device throttle yet.
- Anonymise keeps landlord/supplier names (tax records) and does not rewrite the append-only audit log or documents.
