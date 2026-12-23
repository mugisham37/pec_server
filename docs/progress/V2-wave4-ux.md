# V2 wave 4: languages, contractor field screen, maintenance board, owners' associations, company billing

## Checks

- Server: `pnpm test` 46 files / 155 tests pass. `tsc` has errors only in `test/browser-fixture.ts` (not this work).
- Web: `tsc` clean, `pnpm test` 118 pass, `pnpm build` passes. Lint: no errors in this work; 4 `no-explicit-any` errors in `e2e/helpers.ts` (the Playwright work).
- Not run: the app, a browser, any database. `openapi:emit` (used as a boot check) failed on database login, so Nest wiring of the new providers is unverified. No e2e for the new flows.

## Built

- **en/rw/fr**: rentals, tickets, shop, home, about, contact, checkout, payment status and all account role sections. The choice is stored in the browser; saving the profile language also switches the screen. `lib/i18n.test.ts` fails on untranslated copy in these files.
- **Contractor field screen** `/field/contractor` (site host, account sign-in; the console host redirects): quotes, start, finish with 3 photos, invoice upload, offline queue with discard. Server: `POST account/v1/contractor/uploads`, verbs `work-orders/:id/{start,invoice}`, photos on `done`; new status `started`. Staff see the photos and invoice under the job's files.
- **Maintenance board**: each column is paged by the server (25 a time) with its total. Drag already sent If-Match.
- **Owners' associations**: registers `associations` (spend from reserve, needs Finance edit), `members`, `association-budgets` (approve, bill; the daily job bills each month, split by floor area), `contributions`, `fund-expenses`; console nav "Associations"; account area "Your association" (`account/v1/owner/{contributions,statements}`), paid through payment intents. Ledger `2630` holds the reserve fund.
- **Company billing** (S158): admin `/billing`; `platform/v1/billing/{settings,plans,invoices,run,invoices/:id/request-payment,invoices/:id/void}`. Job `billing` every 10 minutes: monthly invoices (due 7 days after issue), CEO notified, company suspended after the grace period, resumed once settled. Off by default. A manual suspension is never lifted by billing.

## Schema changes (for the migration)

1. Enum `identity.party_role`: add `unit-owner`.
2. New tables (`database/schema/billing.ts`, no RLS): `platform.settings`, `platform.plans`, `platform.company_invoices`.
3. Grants, because payments are booked as `pec_app`:

```sql
GRANT USAGE ON SCHEMA platform TO pec_app;
GRANT SELECT ON platform.settings TO pec_app;
GRANT SELECT, UPDATE ON platform.company_invoices TO pec_app;
```

No new tables for associations or contractor work (`rental_records` kinds).

## Gaps and choices

- Contributions are **not** `rent_invoices` (those require a lease). They are their own records paid through the same payment intents; no late fees, partial payment, reminders or PDF receipt for them.
- Billing: the collecting company needs live providers and a default money account for MoMo/Airtel. No company-side invoice screen (the CEO gets a message), no VAT invoice, no manual "mark paid" for bank transfers, price is one flat amount per plan.
- Legal pages: `GET public/v1/legal/:doc` does not exist, so they show "not found". No legal text was written; someone must supply it in three languages.
- Still English: server messages (API errors, the account home's urgent cards, payment and record labels), product/event/listing content, shop categories, dates (English format), the field offline banner, and shared error screens.
- `/field/contractor` works offline for sending only; the job list needs a connection.

## For a native speaker (`pec_web/src/lib/i18n.strings.ts`)

All Kinyarwanda is unreviewed. Check first:

- "Ingwate yo gufata umwanya" (holding deposit), "Caution" / "acompte de réservation"
- "Ikigega cy'ingoboka" (reserve fund), "Imisanzu" (contributions), "Ishyirahamwe" for an owners' association (fr "copropriété")
- "Integuza" (notice), "Raporo" for statement, "Avansi" (agent float), "Umusoro ufatirwa" (withholding)
- "Amabwiriza y'akazi" (work orders), "Passkey", "Kode yo kugura mbere" (presale code), "Ibibazwe"/"Kubara" (settlements)
- Count phrases without plural forms: "Ibyumba {n}", "Hasigaye {n} gusa", "{n} ch.", "{n} sdb"
- French: "Relevé", "Décompte", "Livrables et stands", "Revendeur de billets"
