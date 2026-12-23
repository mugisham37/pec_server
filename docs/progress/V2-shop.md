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

## Gaps
- Online payment can't use points or gift cards; only the till can.
- An exchange is a claim; no replacement order is made automatically.
- No VAT reversal on supplier returns. Courier is a simulator only.
- A delivery photo taken offline is dropped; the rest of the proof is queued.
- Retail lists are capped, not paged. No Playwright tests; screens were type-checked and linted, not opened in a browser.
