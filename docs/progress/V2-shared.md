# V2 shared platform (account core, people, support, calendar, comms, HR, payroll, taxes, data rights)

## Built

- Account core: urgent actions (`AccountSummaryProvider` registry in `src/account/summary.ts`), profile, messages, data requests; support reply and rating.
- People: record page with timeline, duplicates and merge, invite, export/anonymise with a second-person approval, consent view.
- Support desk, calendar with ICS feed, comms templates and message log, HR (staff, leave, attendance, casuals).
- Payroll run -> approval -> journal (PAYE 2100, RSSB 2400 both shares, net 2700) -> salary payments -> payslips.
- Tax registers: WHT certificates, CIT provision, district property tax. Provider outage notice on console, site and account.
- Approvals "Pay now" calls the pay-now routes. Nav: People, Finance, Support, Calendar, HR & leave, Reports.

## Endpoints

- `/api/account/v1`: GET urgent; GET/POST profile; GET messages[/:id]; GET/POST data-requests, GET data-requests/:id[/download]; POST support-tickets/:id/reply, /rate.
- `/api/v1`: parties/:id/timeline, parties/:id/data-requests, parties/data-requests[/:id/decide|download]; support-tickets/:id (+assign, status, reply); comms/templates/test; hr/*; calendar, calendar/feed; payroll/:period/{run,from-staff,submit,decide,post,pay,payslips/send}, payroll/payslips/:lineId, payroll/mine; taxes/wht-certificates, taxes/cit/:year[/provision], taxes/property/:year; status.
- `/api/public/v1`: status, calendar/:token.

## Tables (architect: generate the migration and end it with `SELECT infra.protect_tenant_tables();`)

identity.data_requests; compliance.payroll_runs, staff_records, leave_types, leave_requests, attendance, property_taxes; compliance.payroll_lines.net/paid_at; work.support_replies, calendar_feeds; work.support_tickets rating columns.

## Screens

Console: people, people/[id], people/duplicates, people/requests, support, calendar, hr, hr/[id], taxes/payroll, taxes/registers, settings/comms[/messages]. Field: clock in/out. Account: home urgent cards, profile, support thread, `/account/privacy`.

## Contract changes

- Direct party export/anonymise routes removed; use data requests.
- `payroll/:period/post` needs an approved run and moves no money.

## Fixed on the way

`PartyRecordsService.linked` could raise "permission denied for schema" during merge (name-form privilege check); now checks by oid.

## Tests

`test/shared-v2.e2e-spec.ts` (flows 34-36, payroll balance): 4/4 pass against a scratch copy with a generated migration.

## Gaps

- Business role cards appear only once each business registers an `AccountSummaryProvider`.
- Calendar has no delivery dates or event rosters (no dated source read yet).
- Payslips are HTML, not PDF. No saved payment methods (history only). Casual workers are not in payroll lines.
- Requisition MoMo "Pay now" asks for the phone; the payee record holds none.
