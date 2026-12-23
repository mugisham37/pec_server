# V2 foundation gaps (shared, platform, identity, parties, payments, comms, analytics, compliance, account)

## Built
- PDF: documents rendered from HTML templates are converted by system Chromium in the worker (`shared/pdf`). No npm dependency.
- SMS, email, WhatsApp providers per company (`provider_settings`): simulator, Africa's Talking, Pindo, WhatsApp, SMTP, Resend. rw/fr built-in templates. OTP, invite and reset sends are recorded in messages.
- Parties: register sync on edit, wider anonymise, account password, passkeys, devices.
- Payments: saved methods, guest retry, pay-now to a saved method, account pay with a saved method, shop returns paid through payout intents.
- Payroll: casual workers in runs, payslip PDF.
- Feature flags enforced on staff routes; error counter in Redis; worker `/health`; `CalendarSources` registry.
- Forecasts (rent roll, break-even, reorder date) and KPI trends.
- OpenAPI response schemas: `@Returns(zodSchema)` / `pageOf` in `shared/openapi-response.ts`.
- Web: eslint jsx-a11y rules at error; saved views and "Download selected" on shared console lists; en/rw/fr for site shell, sign-in, payment status and account.

## Endpoints
- `POST api/public/v1/checkout/orders/:token/retry`
- `api/account/v1`: `auth/password-sign-in`, `auth/passkey/{options,sign-in}`, `auth/security`, `auth/password`, `auth/devices/:id/forget`, `auth/passkeys[/options|/:id]`, `payment-methods`
- `api/v1`: `parties/:partyId/payment-methods`, `{payouts,requisitions}/:ref/pay-methods`, `payroll/:period/payslips/:lineId/pdf`, `payroll/mine/:period/:lineId/pdf`, `forecasts/{rent-roll,break-even,reorder}`

## Schema changes (need a migration, then `SELECT infra.protect_tenant_tables();`)
- `compliance.payroll_lines`: `user_id` nullable, `staff_id`, unique (company, period, staff)
- new `finance.payment_methods`, `identity.party_passkeys`
- `identity.party_accounts`: `password_hash`, `failed_sign_ins`, `locked_until`
- `identity.party_sessions.device_hash`

## Deploy
- Worker needs Chromium (Dockerfile adds it; `CHROMIUM_PATH` overrides). `WORKER_HEALTH_PORT` optional.
- `SMS_PROVIDER`, `SMS_SENDER`, `AT_*`, `PINDO_TOKEN`, `WHATSAPP_*` env vars are gone: set them per company.

## Screens
`/reports/trends`, `/account/security`, saved methods on `/people/[id]`, retry on `/pay/[id]`, password and passkey on `/sign-in`, saved-method picker in the approval sheet and account payments.

## Gaps
- Approvals context still loads shared data, not per-screen reads.
- Users and tax returns are not server-paged in web (contracts already is).
- Web remote modules still use `data/contracts` hand-written types; only new screens use generated `Response<>`.
- Saved views and download are on transactions, bills, invoices, requisitions, documents, users, contracts only.
- Public rentals, tickets and shop page copy is not translated.
- Card tokens are stored but not charged (hosted checkout is still used).
- Passkeys, SMTP, Resend and real SMS providers are untested live; new screens are untested in a browser.
- Casual pay is taxed like salaries: confirm with an accountant.
- Existing companies have no rw/fr template rows (built-in translations cover them).
