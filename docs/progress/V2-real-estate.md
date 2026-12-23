# V2 real estate (plan §6.1)

Checked: server and web `tsc`, `pnpm test`, web lint and build; `test/rentals.e2e-spec.ts` (flows 2, 3, 5-13 as API steps, and the
split-table move) against a throwaway database with a locally generated migration. Not run: a browser.

## Migration (architect)
- `real_estate.rental_records` (register shape: `base()`, ref, parentId, data, status).
- Same shape plus constraints: `listings` (generated market/district/bedrooms), `meters` (generated utility/number/rate, unit FK),
  `meter_readings` (meter FK, value >= previous), `charge_pools`, `bill_runs`, `payment_plans` (one active per lease,
  2-24 instalments), `deposit_settlements` (0 <= amount <= held).
- Then `SELECT infra.protect_tenant_tables();`.
- Data move, only if `rental_records` already holds rows: append `MOVE_STATEMENTS` from
  `src/real-estate/rentals/move-records.ts` to the migration (repeatable; meters before readings).
- `leases.terms`, `rent_invoices.description|fx`, `rent_invoice_kind` + `service-charge`, `utility`, `extra`.
- Generation currently fails on a duplicate index name `party_passkeys_user_id_index` in `database/schema/parties.ts`
  (`[...indexes(t), index().on(t.userId)]`; not real-estate code).

## Design
The §6.1 registers share one table (`kind` + zod-checked `data`; the constrained ones have their own tables, see below) and one engine (`src/real-estate/rentals`):
`GET|POST /api/v1/rentals/:kind`, `GET :id`, `POST :id/:verb`. Kinds: listings, leads, viewings, applications,
condition-reports, settlements, notices, sublets, payment-plans, collections, move-outs, inspections, charge-pools,
meters, readings, tokens, fx-rates, contractors, quotes, work-orders, preventive, assets, agreements, approvals,
expenses, compliance, offers, checklist, co-agents, instalments, projects, project-units, reservations, availability, bill-runs.

Also: `real-estate/options|uploads|jobs/run|statements/:leaseId|tax-summary/:landlordId`,
`leases/:ref/send-for-signature|activate`, public `listings, properties/:id, units/:id[/viewing-slots|viewings|applications],
applications/:ref, leads/landlord`, account `tenant|landlord|contractor/:section[/:id[/:verb]]`.
Daily job `rentals`: escalations, service charges, USD re-rating, statements, collections, preventive work.

## Screens
Public S72-S80 and account S103-S113 existed and now have APIs. Console: one page per register
(`/real-estate/[register]`), nav grouped Market/Lease/Bill/Maintain/Owners/Sell/Properties; no URL changed, so no redirects.
Field `/field/caretaker` (jobs, inspections, meter round, offline outbox).

## Gap closure (W3)
- New-lease form: escalation, USD + rate, guarantor, extras, break clause, notice period. Offer acceptance takes the agreement document.
- Public application documents: `POST units/:id/uploads` (throttled, published units, PDF/JPEG/PNG, 5 MB), up to 5 per application;
  staff links at `GET rentals/:kind/:id/files`.
- Caretaker photos (inspections, meter readings, maintenance jobs) queue offline and upload before the write:
  `GET|POST maintenance/:ref/photos`.
- Viewing slots from `availability` (weekly hours and date exceptions per agent; default 10/14/16 Mon-Sat); the daily job reminds
  viewers within 36 hours.
- Co-agent split posts an approved bill per co-agent when the deal completes (shares capped at 90%).
- A requisition is needed only above RWF 500,000, unless the cost is landlord-charged and within the approved work order
  (`needsRequisition`).
- Keyset and SQL aggregates for property cards; maintenance and deals server-paged; totals only on the first page.
- Account role cards (`AccountSummaryProvider` `real-estate`); calendar move-ins and move-outs.

## Gaps
- Owners' associations: not built (plan default: later).
- No receipts/statement/tax PDFs; lease documents are HTML (no PDF renderer).
- No contractor field screen (contractors use the account); photos on their "done" step are dropped.
- Maintenance board shows the first 100 open tickets.
- Sub-let and mortgage status are records only.
- Service-charge true-up bills shortfalls only; re-billed charges post to other income (4300), not to the landlord.
