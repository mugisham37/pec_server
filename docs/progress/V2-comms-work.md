# V2 comms, documents, work and analytics (plan §5.4, §5.8, §5.9, §5.10, §6.4)

Only `tsc --noEmit` ran. Specs written, not run. Nothing migrated or booted.

## Migration (architect)
New PG schemas `comms`, `templates`, `work`, `analytics`; new columns `real_estate.maintenance_tickets.work_item_id`, `events.event_tasks.work_item_id`.
**Add the four schemas to the list in `infra.protect_tenant_tables()`** (it grants `pec_app` and turns on RLS), then run it. Without this every query on them fails.
Existing companies have no seeded templates and use the built-in ones.

## Built
- **Comms** (`src/comms`, `src/providers/comms`): `message_templates`, `messages` (address and body encrypted), `comm_preferences`. `CommsService.send(eventKey, {userId|partyId|phone|email}, data, related?, {channels,text,subject})`; delivery by `comms.deliver` outbox job. Simulator, Africa's Talking, Pindo, WhatsApp Cloud, `@nestjs/mail`. Delivery reports: `CommsWebhooks.handle(provider, body)` (global; the caller checks signatures).
  Staff: `/api/v1/comms/templates` (GET, POST, PATCH, DELETE, POST preview), `/comms/messages` (keyset; partyId/entity), `/comms/messages/:id/resend`, `PUT /comms/preferences`.
  All former mail/SMS call sites and the account `OtpSender` go through it. `SmsAdapter` removed.
- **Documents** (`src/templates`): `document_templates`, `signatures`. `/api/v1/document-templates` (CRUD, `:id/render`), `/api/v1/signatures` (list with tamper check, `requests`, `:id/download|otp|sign`), `/api/account/v1/signatures` (list, download, otp, sign).
- **Work** (`src/work`): `work_items`, `support_tickets`. `/api/v1/work-items` (list, get, create, PATCH, `:id/status`, `:id/comments`), `/api/v1/support-tickets` (list, create), `/api/account/v1/support-tickets` (list, get, open), `POST /api/public/v1/contact` (`company` slug). Maintenance tickets and event tasks write their work item (`syncWorkItem`).
- **Analytics** (`src/analytics`): `kpi_snapshots`, job `kpi-snapshots` (01:30), `GET /api/v1/kpis?business&metric&from&to`.

## New env (all optional)
`SMS_PROVIDER` (simulator|africastalking|pindo), `SMS_SENDER`, `AT_USERNAME`, `AT_API_KEY`, `PINDO_TOKEN`, `WHATSAPP_TOKEN`, `WHATSAPP_PHONE_ID`.

## Edits outside my folders
shared/services.module, shared/notify, shared/storage (`put` accepts generated HTML), shared/template.ts (new), org/company-bootstrap, jobs/*, config/env, maintenance.service, events.service, box-office, invoices, reminders.handler, payments.handlers (shop), links.service, parties.module (OtpSender binding), parties.service (merge drops the duplicate's clashing preference), schema index, app.module.

## Left / limits
- Documents render to HTML, not PDF (no renderer installed).
- Providers are chosen by env, not per company; real adapters are untested. Email is still `LogMailTransport` (set SMTP/SES in services.module).
- WhatsApp sends free text; business-initiated messages need approved templates. Pindo report fields unverified.
- Only English templates are built in; rw/fr fall back to it until a company adds rows.
- Signed-out sign-in codes and password resets have no company, so they are sent directly and not recorded.
- Provider webhook controller for delivery reports is not mine.
- Work items: newest-first only. Existing maintenance tickets and event tasks get a work item on their next change (no backfill).
- Public contact form is throttled by IP only; no captcha.
- pec_web: nothing built.
