# V2 events (Tickets S81-S88, S114-S116, S125-S127, door S164-S166, till S167-S168, flows 14-22)

## Built
Public event page with access codes, fees, notify-me and waitlist; e-tickets by SMS/email/WhatsApp with wallet passes; ticket
transfer, name change, upgrade, exchange and refund request/approval; dynamic tiers, access codes, per-buyer caps, booking fee;
venue layout designer and seat picker; gates, zones, re-entry, occupancy; guests, allowances, RSVP, accreditation passes;
artists, partner settlements, sponsors, vendors, booths, deliverables; shifts, run of show, equipment, permits, incidents,
series; agents (float, allocations, sales); box-office cash-up with sign-off; postpone/cancel choice; surveys/NPS.

## Endpoints (src/events/ops)
- Staff /api/v1/event-ops: records, records/:id, records/:id/actions/:action, events/:slug/{dashboard,migrate-income,offer-choice,survey,cashup,gate,occupancy}, tickets/:code/:action, requests/:id/{approve,reject}
- Public /api/public/v1: events/:slug/notify, tickets/order/:token, tickets/:code, tickets/:code/wallet/{apple,google}, event-links/:code
- Account /api/account/v1: buyer/{tickets,transfers,waitlist}, partner/{contracts,settlements,deliverables},
  agent/{allocations,allocations/:id/sell,sales,float}
- Staff till: POST /api/v1/events/:slug/orders (checkout `box-office` channel; same path as before, new home)

## Tables
events.event_records (kind + zod data), events.gate_movements; tickets.party_id, tickets.phone; sale channel "agent";
payment purposes event-payout, ticket-upgrade. New env (optional): SITE_ORIGIN, GOOGLE_WALLET_*.

## Gap round
- Till sells through the shared checkout: booking fee per channel (`policy.tillFee`, else `bookingFee`), buyer cap (phone
  required), capacity holds. Cash-up and shifts unchanged.
- Agent allocations hold capacity (owner = allocation record); agents (party role `agent`) sell and see float in /account/agent.
- Exchange across events: difference charged by payment intent, or refunded (buyer requests are staff-approved).
- Corporate booking record: quote, finance invoice, paid, named tickets from a CSV.
- Partner contracts from a document template, signed by OTP in the partner account.
- Apple wallet passes signed when APPLE_WALLET_* are set (needs openssl; added to the Dockerfile).
- /field/door opens and checks tickets offline (service worker keeps me, events, ticket list; entries queue in the outbox).
  Signing out or a 401 clears the kept data.
- Account summary cards, event and roster calendar entries, list totals on the first page only.

## Screens
Site event/ticket pages, /site/tickets/respond/[code]; buyer, partner and agent account sections; /events/venues,
/events/manage/[view] (Plan/Sell/Run/Close, corporate bookings); /field/door; seat picker and cash-up in the till.

## Checks
test/events-v2.e2e-spec.ts 13/13 (scratch copy with a temporary migration). Server tsc clean, unit tests 153/153; web tsc
clean, lint 0 errors, 116/116 tests, next build passes. Screens and door offline mode were not tried in a browser.

## Gaps
- Migration not generated (needs infra.protect_tenant_tables() afterwards). Duplicate index `party_passkeys_user_id_index`
  in schema/parties.ts makes drizzle-kit generate fail.
- This round adds no tables or columns: new record kind `booking` and request type `exchange` live in existing text/jsonb.
- Wallet passes unsigned without keys; signing tested only with a self-signed certificate.
- Door offline: entry only (exits, PASS/GST codes need signal); two offline phones cannot see each other's scans until sync;
  open the door once online before relying on it.
- Permit documents go through the existing event documents upload. Invitations reuse the event.changed template.
- Record lists cap at 1000.

## Edits outside events
schema index/payments, domain/events, checkout (service, schemas, catalog, controllers), payments/purpose.handlers,
config/env, app.module, worker.module, calendar.service (roster shifts), templates/signatures.service (OTP channel for
party signers), calendar.sources (a synchronously throwing source no longer fails the calendar), Dockerfile (openssl). Web: account sections, field runtime, service worker, session (offline in /field).
