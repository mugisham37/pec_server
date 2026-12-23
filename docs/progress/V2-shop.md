# V2 shop (plan §6.3)

## Built
- `src/ecommerce/retail` (`RetailModule`): catalogue details, option matrix, category tree, reviews; delivery zones/slots, pick/pack/dispatch, riders, proof (code, photo, signature, GPS), COD handover, pickup code, public tracking; till, shifts/cash-up, discount approval, split payment, EBM, gift cards, store credit, loyalty; business accounts, quotes, claims; transfers/counts/batches/serials/reorder/ageing screens; RFQ, three-way match, landed cost, supplier returns and performance; WhatsApp order intake, product feed, courier interface + simulator.
- Changed: products/variants columns, checkout delivery zone + slot + publish channels, ledger accounts 2620 and 5910.

## Endpoints
- Staff `/api/v1/retail/`: `{section}` (GET, POST), `{section}/{id}/{verb}`, `till*`, `riders`, `my-run`, `my-run/{ref}/{deliver|fail}`.
- Public: `shop/products/:slug`, `shop/zones`, `shop/feed.csv`, `track/:token`. Account: `customer/*`, `supplier/*`. Hook: `POST /api/hooks/whatsapp-orders/:company` (HMAC, secret shown under Sales channels).

## Tables
`src/database/schema/shop.ts` (in the `commerce` schema).

## Screens
Console `/ecommerce/m/:section`, nav grouped Catalogue/Sell/Fulfil/Stock/Buy (old URLs unchanged). Field `/field/{till,rider,stock}`. Storefront gallery, reviews, delivery zones. Account customer and supplier sections.

## For the architect
- Generate the migration, then run `SELECT infra.protect_tenant_tables();` in it (new tables in `commerce`, new `products` columns, `variants.barcode`).
- `test/harness.ts` now boots with `rawBody: true`, as `main.ts` does.

## Wave 3

Closed:
- Online redemption: gift cards and store credit by code (public checkout), loyalty points too when signed in (`/api/account/v1/checkout/{balance,price,orders}`). Taken when the order is placed; given back on expiry or cancel. Card codes are now 12 characters. Points and cards can't be combined with cash on delivery.
- A web "cash" delivery order is now real cash on delivery (confirmed at once, checkout status `cod`); before, it expired after 15 minutes.
- Exchanges: claim command `replace` returns the goods as store credit and creates the replacement order. The shortfall is a payment intent; the surplus is an outgoing intent (subject `exchange-refund`).
- Store-credit refunds now issue a store credit card. Cash refunds and cancellations no longer pay out the part paid with points or cards. No refund of any kind on an unpaid order.
- Supplier returns reverse input VAT.
- Courier: `HttpCourier` (`POST {url}/shipments`, bearer key), chosen in Shop settings; the simulator is the default.
- Offline delivery photos are queued in IndexedDB and uploaded on reconnect.
- Retail lists: keyset paging, search, sort, status filter; totals and status counts on the first page. Short setup lists (categories, zones, promotions, price lists, reorder, performance and the like) are sliced by offset. `/api/v1/stock/{levels,transfers,counts,batches,serials}` take `cursor` and `limit`.
- Stock counts: the store manager posts up to the limit in Shop settings (minimum 100,000 RWF); above it goes to Finance / CEO through the `stock-write-off` approval.
- Module switch covers shop checkout, `shop/*` and the customer and supplier account routes. Account home cards and calendar deliveries added.

### Schema changes (needs a migration, then `SELECT infra.protect_tenant_tables();`)
- New table `commerce.shop_settings` (`count_variance_limit`, `courier_url`, `courier_key`, unique `company_id`).
- `commerce.checkout_orders.stored_value` jsonb; enum `checkout_status` gains `cod`.
- `commerce.claims.replacement_ref` text, `refund_due` bigint.

## Gaps
- A cancelled or failed exchange-refund intent leaves the credit reserved on the claim: record it by hand against the same intent.
- Web cash-on-delivery orders need no deposit or phone check, so a fake one holds stock until staff cancel it.
- The HTTP courier books only (no status callback). A real courier with another API shape needs its own class.
- Deliveries have a slot, not a date: the calendar shows them on the day the rider was assigned.
- No Playwright tests; screens were type-checked and built, not opened in a browser.
