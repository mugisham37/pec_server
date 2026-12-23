# V2 commerce core

## Built
- `src/locations`: location tree and venue seat maps.
  - `GET/POST /api/v1/locations`, `PATCH/DELETE :id` (delete = archive branch, refused with stock), `POST :id/move`
  - `GET/PUT /api/v1/locations/venues/:venueId/seat-map`. A seat's `priceZone` is the **name of the ticket type** that sells it.
- Stock: every movement has a location and unit cost; `stock.stock_levels` holds onHand/reserved/avgCost; FEFO batches and serials are applied in `StockRepository.move`.
  - `/api/v1/stock/`: `levels`, `reorder-suggestions`, `PUT reorder-points`, `transfers` (+`/:ref/dispatch|receive|cancel`), `counts` (+`/:ref/start|lines|submit|approve|cancel`), `batches`, `serials`
  - PO receive takes `locationId`, and `batch` / `serials` per line.
- Ledger: receipts now debit inventory 1300 (was 5000). Sales/returns/cancels post COGS 5050; write-offs/adjustments 5060; opening stock against 3000. Both new codes count as cost of sales.
- Selling: `/api/v1/promotions`, `/api/v1/price-lists`, `PATCH /api/v1/events/:slug/waiting-room`, `POST /api/v1/checkout/{price,hold,orders}` (tills).
- Public (`x-company` header, else the only active company):
  - `GET /api/public/v1/catalog/{categories,products,products/:slug}`
  - `GET /api/public/v1/events`, `:slug`, `:slug/availability`, `:slug/seats`
  - `POST|GET /api/public/v1/queue/:slug`
  - `POST /api/public/v1/checkout/{price,hold,release,orders}`, `GET checkout/orders/:token`
- Payments: `CheckoutService` wraps the `shop-order` / `ticket-order` purpose handlers at bootstrap (other orders still go to the staff handlers). `onShopOrderPaid` / `onTicketOrderPaid` are its methods. An unfulfillable paid order throws, so payments keeps the money in suspense.
- Job `checkout-expiry` (every minute) releases holds and cancels unpaid orders.

## Edits outside locations/checkout/ecommerce
`events/box-office.service.ts` (online reserve/confirm/expire, staff sales respect holds, markPaid issues missing tickets), `events.module.ts` (exports), `imports/importers.ts`, `jobs/{schedules,jobs.processor,jobs.module}.ts`, `finance/ledger/accounts.ts`, `finance/reports/statements.ts`, `domain/{ecommerce,settings}.ts` (movement reason `transfer`; doc types `stock-transfer`, `stock-count`), schemas `ecommerce`, `events` (`venues.location_id`, `events.waiting_room_size`), `real-estate` (`units.location_id`), new `locations`, `stock`, `commerce`, `app.module.ts`.

## For the architect
- Migration: new schemas `locations`, `stock`, `commerce` need `pec_app` grants and the tenant RLS policy; new enum values; new columns.
- After migrating, run `StockRepository.migrateToLocations(tx)` per company (also happens lazily on a variant's first movement). It posts existing stock value into 1300 against opening equity.

## Left
- Not booted or e2e-tested (no migration yet). `holds.spec` needs the dev Redis.
- Delivery fee is flat 2,000 RWF. No bot challenge on checkout/queue (only the global throttle). Stock lists are unpaged.
- pec_web: no screens; new movement reason `transfer` must be accepted by the web contracts.
