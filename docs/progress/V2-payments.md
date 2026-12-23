# V2 payments and providers

## Built
- `src/payments`: intents, attempts, raw webhooks, refunds (`database/schema/payments.ts`, in the `finance` schema so RLS covers it). Purpose registry with handlers for rent-invoice/deposit, shop-order, ticket-order, payout (landlord payout, requisition), refund. `PaymentsService.createIntent/start/markSucceeded/recordManual/cancel/retry/refund`.
- `src/providers`: MoMo, Airtel, Flutterwave, RRA VSDC (**best effort, not certified**), one simulator, CSV and MT940 statement parsers, `ProviderRegistry` (per company, breaker, `provider_calls`). Production refuses the simulator. The old `EbmAdapter`/`TinLookupAdapter` now resolve through it; Momo/Airtel adapters removed.
- Money that arrives but cannot be booked (order cancelled, already paid) is held in ledger 1999, flagged `applyError`; list with `?unapplied=true`, then retry or refund. Fees post to 5900.
- Statement import takes `file: {format: csv|mt940, content}` and matches lines by provider reference.

## Endpoints
- `/api/v1/payment-intents` GET, GET :id, POST, POST record-manual, :id/cancel, :id/retry, :id/refunds
- `/api/v1/payouts/:ref/pay-now`, `/api/v1/requisitions/:ref/pay-now`
- `/api/v1/leases/:ref/momo-requests`, `/api/v1/momo-requests/:providerRef` (wrappers; success books the receipt)
- `/api/account/v1/payments` GET, GET :id, POST :id/pay
- `/api/platform/v1/providers` GET ?companyId, PUT, POST test, GET calls
- `/api/hooks/:provider` POST/PUT (payments; also forwards SMS/WhatsApp delivery reports to comms, `?token=`)

## Provider credentials (write-only)
- momo: `collection|disbursement` + `SubscriptionKey/ApiUser/ApiKey`, `webhookSecret`, `callbackBase`
- airtel: `clientId`, `clientSecret`, `encryptedPin`, `hashKey`; flutterwave: `secretKey`, `webhookHash`; rra: `baseUrl`, `tin`, `bhfId`; simulator: `delayMs`, `failureRate`, `feeBps` (phones ending in 0 fail)

## Changes in other folders
app/worker modules (register), `main.ts` (rawBody), `shared/adapters`, `shared/idempotency` (party scope), ecommerce payout handler and module exports, events `markPaid(method)` and export, real-estate (momo routes moved, mobile money reference booked once, payout in-flight guard), requisitions (`PAYNOW-` references refused, in-flight guard), operations export, finance reconciliation.

## Left
- **pec_web**: approvals "Pay now" must call the `pay-now` routes (the old `PAYNOW-` call is now refused).
- Migration (architect). Simulator webhooks need the API reachable on `127.0.0.1:PORT` from the worker; polling covers it otherwise.
- Nothing run: tsc only; `payments.spec.ts` written, not run; DI not booted (worker now loads real-estate and operations modules).
- Real adapters untested against sandboxes (MoMo/Airtel/Flutterwave from public docs; VSDC field codes need RRA certification).
- Shop returns payout still calls the provider directly (books are posted by the return); make it a payout intent to track late failures.
- No `invoice`/`other` handlers; comms hook tokens have no screen (`WebhooksService.commsToken`).
