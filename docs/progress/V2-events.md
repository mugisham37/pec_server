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
- Account /api/account/v1: buyer/{tickets,transfers,waitlist}, partner/{contracts,settlements,deliverables}

## Tables
events.event_records (kind + zod data), events.gate_movements; tickets.party_id, tickets.phone; sale channel "agent";
payment purposes event-payout, ticket-upgrade. New env (optional): SITE_ORIGIN, GOOGLE_WALLET_*.

## Screens
Site event/ticket pages, /site/tickets/respond/[code]; buyer and partner account sections; /events/venues, /events/manage/[view]
(Plan/Sell/Run/Close; old URLs unchanged); /field/door; seat picker and cash-up in the till.

## Checks
test/events-v2.e2e-spec.ts 6/6 (scratch copy with a temporary migration). Server tsc clean for events; web tsc clean, lint 0 errors.
Screens were not opened in a browser.

## Gaps
- Migration not generated (needs infra.protect_tenant_tables() afterwards). src/database/schema/shop.ts po_confirmations declares a duplicate index that makes drizzle-kit generate fail.
- Wallet passes unsigned without keys. Agent allocations do not reserve capacity; agents sell through staff (no agent login).
- No corporate quote / named-list issuance beyond the existing corporate sale. Exchange is within one event only.
- Box office uses its own sell path (dynamic price and seats apply; booking fee and buyer cap do not).
- Permit documents go through the existing event documents upload; partner e-signature is a typed name (no template picker in UI).
- Invitations reuse the event.changed message template. Record lists cap at 1000.

## Edits outside events
schema index/payments, domain/events, checkout (service, schemas, catalog, public controller), payments/purpose.handlers
(VAT reversal on ticket refunds), config/env, app.module, worker.module.
