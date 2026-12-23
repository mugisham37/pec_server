# V2 real estate (plan §6.1)

Checked: server and web `tsc`, real-estate unit specs, web nav tests, eslint on touched web files.
Not run: `test/rentals.e2e-spec.ts` (flows 2, 3, 6, 9; needs the migration), app boot, browser.

## Migration (architect)
`real_estate.rental_records` (new, then `infra.protect_tenant_tables()`), `leases.terms`, `rent_invoices.description|fx`,
`rent_invoice_kind` + `service-charge`, `utility`, `extra`.

## Design
The §6.1 registers share one table (`kind` + zod-checked `data`) and one engine (`src/real-estate/rentals`):
`GET|POST /api/v1/rentals/:kind`, `GET :id`, `POST :id/:verb`. Kinds: listings, leads, viewings, applications,
condition-reports, settlements, notices, sublets, payment-plans, collections, move-outs, inspections, charge-pools,
meters, readings, tokens, fx-rates, contractors, quotes, work-orders, preventive, assets, agreements, approvals,
expenses, compliance, offers, checklist, co-agents, instalments, projects, project-units, reservations.

Also: `real-estate/options|uploads|jobs/run|statements/:leaseId|tax-summary/:landlordId`,
`leases/:ref/send-for-signature|activate`, public `listings, properties/:id, units/:id[/viewing-slots|viewings|applications],
applications/:ref, leads/landlord`, account `tenant|landlord|contractor/:section[/:id[/:verb]]`.
Daily job `rentals`: escalations, service charges, USD re-rating, statements, collections, preventive work.

## Screens
Public S72-S80 and account S103-S113 existed and now have APIs. Console: one page per register
(`/real-estate/[register]`), nav grouped Market/Lease/Bill/Maintain/Owners/Sell/Properties; no URL changed, so no redirects.
Field `/field/caretaker` (jobs, inspections, meter round, offline outbox).

## Gaps
- Owners' associations: not built (plan default: later). Contract flows 1-13 exist as API steps; 5, 7, 8, 10-13 have no e2e.
- No receipts/statement/tax PDFs; lease documents are HTML (no PDF renderer). Console has no lease-terms (escalation, USD, guarantor) inputs on the new-lease form; API accepts `terms`.
- Viewing slots are fixed times for every agent; no reminders for viewings.
- Applications take no document uploads on the public side.
- Field: no photos offline or online, no contractor screen (contractors use the account).
- Sub-let, co-agent split and mortgage status are records only; the split is not posted to the ledger.
- Service-charge true-up bills shortfalls only; re-billed charges post to other income (4300), not to the landlord.
- A contractor bill above the internal maintenance limit still needs a requisition, besides the landlord's approval.
