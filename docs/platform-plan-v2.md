# PEC Platform Plan v2: the whole business, inside and outside

Status: **plan only, waiting for your go-ahead.** Written 2026-12-23. It builds on `docs/business-gap-analysis.md`; read that first for the list of gaps.

Goal: PEC covers every process of real estate, events/ticketing and e-commerce, for every stakeholder, with a public side for customers and an inside side for staff. Each side has its own experience; both run on one clean back end. Nothing already built is lost. Duplicated or weak parts are merged or replaced.

---

## Contents

1. Principles
2. The product map: who uses what, where
3. System architecture
4. Third-party providers: build everything now, switch on later
5. Back end: foundation changes (refactor, merge, remove)
6. Back end: new modules per business
7. Front end: design system and approach
8. Front end: the public site (marketing, rentals, tickets, shop)
9. Front end: the customer account (portal)
10. Front end: the staff console (reorganised)
11. Front end: platform owner console
12. Field (mobile) apps
13. End-to-end process catalogue (every business process, start to finish)
14. Data migration from today's model
15. Security, privacy and compliance
16. Performance and scale
17. Testing and definition of done
18. Delivery phases
19. Decisions for you (defaults used if you don't answer)
20. Risks

---

## 1. Principles

1. **Outside and inside are separated.** Customers never see the staff dashboard; staff never do customer work in a customer screen. The public site, the customer account, the staff console and the platform owner console are four separate experiences on one API.
2. **One record, many roles.** A person is stored once (a "party"). Being a tenant, ticket buyer, shop customer, landlord, supplier, artist or sponsor is a role on that party.
3. **Every money movement goes through one payment layer** (payment intents) and one ledger. Rent, tickets, orders, payouts and refunds all use the same path.
4. **Every outside provider sits behind an adapter**, with a full simulator. All features are built and tested now; real providers are switched on by configuration later.
5. **The life cycle drives navigation.** Each business's console is ordered the way the work happens (find → sign → serve → bill → close), not by table names.
6. **Keep, merge, then add.** Existing screens and endpoints are kept when they fit, merged when they duplicate, and replaced only with a migration path. §14 lists every change.
7. **Rules that live in two places become one.** Today some rules exist in both SQL and TypeScript, and some in both web and server. Each is kept in one place, with a test.
8. **Done means done:** screen designed, endpoint built, database migrated, permissions, audit, tests (unit + end-to-end + browser), docs, and the provider simulator.

---

## 2. The product map

| Experience                 | Address (example)                        | Who                                                                                                                   | What                                                                                                                                                                                                                                                                                                                                                                     |
| -------------------------- | ---------------------------------------- | --------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ |
| **Public site**            | `pec.rw`                                 | Anyone                                                                                                                | Company landing page; one page each for the three businesses; **Rentals** (search properties, view units, book a viewing, apply); **Tickets** (event listings, seat/ticket choice, checkout); **Shop** (catalogue, cart, checkout); contact, about, legal pages                                                                                                          |
| **Customer account**       | `pec.rw/account`                         | Tenants, landlords, ticket buyers, shop customers, business customers, suppliers, artists/promoters, sponsors/vendors | Sign in with phone + one-time code (or email). One account; the menu shows only the roles the person has. Tenant: rent, receipts, maintenance requests, lease, notices. Landlord: statements, payouts, approvals. Buyer: tickets, transfers, refunds. Customer: orders, tracking, returns, loyalty. Supplier: POs, deliveries, invoices. Partner: settlements, contracts |
| **Staff console**          | `console.pec.rw` (today's `pec_web`)     | PEC staff by role                                                                                                     | Everything internal, reorganised by life cycle (§10)                                                                                                                                                                                                                                                                                                                     |
| **Platform owner console** | `admin.pec.rw`                           | Platform owner/support                                                                                                | Companies, plans, provider settings, health, support sessions (impersonation), platform audit. **Today the server has the endpoints but there is no screen; this plan adds it**                                                                                                                                                                                          |
| **Field apps**             | `console.pec.rw/field` (installable PWA) | Caretakers, contractors, door staff, box-office cashiers, riders, stock counters, POS cashiers                        | Phone-first, offline-capable task screens                                                                                                                                                                                                                                                                                                                                |

Each experience has its own layout, navigation and sign-in. They share the design system (§7) so the brand feels like one company.

---

## 3. System architecture

### 3.1 Repos and apps

- **Convert to one pnpm monorepo** (`pec/`), using the outer folder that already exists. It holds:
  - `apps/api`: today's `pec_server`
  - `apps/console`: today's `pec_web`; the field apps live here under `/field`
  - `apps/site`: **new** Next.js app with the public site and the customer account
  - `apps/admin`: **new** Next.js app for the platform owner
  - `packages/ui`: design tokens and shared components, extracted from `pec_web/src/components/ui`
  - `packages/api-client`: TypeScript client **generated from the API's OpenAPI spec**
  - `packages/domain`: pure rules (dates, money, VAT, permissions), shared by the API and the apps
- Why: today `pec_web/src/data/contracts` holds hand-written types, generated from the old demo signatures, that can drift from the server. A generated client removes that drift and the bulky duplicate types. Shared UI keeps four apps consistent.
- The git history of both repos is kept (`git subtree` or a history-preserving merge). The two GitHub repos either become the monorepo or are archived. Decision §19.1.

### 3.2 API shape

- Three API surfaces on the same server, each with its own guard:

| Surface  | Path                 | Sign-in                   | Used by                                                                                           |
| -------- | -------------------- | ------------------------- | ------------------------------------------------------------------------------------------------- |
| Staff    | `/api/v1/*`          | Staff session (today's)   | The console and the field apps                                                                    |
| Public   | `/api/public/v1/*`   | None                      | The public site. Read-only catalogue, listings and events; cached; rate-limited; no personal data |
| Account  | `/api/account/v1/*`  | Party session (phone OTP) | The customer account. Each request is scoped to the signed-in party's own records                 |
| Platform | `/api/platform/v1/*` | Platform session          | The platform owner console. Today's platform routes move here                                     |
| Webhooks | `/api/hooks/*`       | Provider signature        | Payment providers, EBM, SMS delivery reports, couriers                                            |

- Company routing on the public side: `company slug` in the host name or path. Several companies can each have a public site later, without code changes.

### 3.3 Back-end layers (kept, made explicit)

`controller → service (use case) → domain rules (pure) → repository (Drizzle) → ledger/outbox`. Provider calls go only through adapters, from outbox jobs or webhooks, never inside a database transaction.

### 3.4 Data stores

- Postgres stays the single source of truth.
- Redis adds:
  - ticket and stock **holds** (time-limited reservations)
  - the on-sale **waiting room** queue
  - caching of public catalogue pages
  - rate limits
- Object storage (S3/MinIO) holds images, documents, e-tickets and receipts. Public images go through a CDN with resized variants.
- Search: Postgres full-text + `pg_trgm` (already enabled) for public search. Meilisearch/Typesense only if it gets slow (shortcut noted).

---

## 4. Third-party providers: build everything now, switch on later

Every provider gets:

- an **interface**
- a **simulator** (realistic delays, failures, webhooks sent back)
- the **real adapter**, written against the provider's documentation
- **contract tests** that run against the simulator, and against the provider's sandbox when credentials exist
- a **provider settings screen** in the platform console, showing keys (write-only), sandbox/live mode, health and a recent-calls log

Status of each provider:

- **Pending:** the real adapter is built and tested on the simulator, but not live
- **Sandbox:** tested against the provider's test environment
- **Live:** in production use

| Capability                         | Providers (Rwanda)                                                                            | Used for                                                  |
| ---------------------------------- | --------------------------------------------------------------------------------------------- | --------------------------------------------------------- |
| Mobile money collection and payout | MTN MoMo (Collections, Disbursements API), Airtel Money                                       | Rent, tickets, orders, payouts, refunds, casual staff pay |
| Cards                              | A local acquirer or aggregator (e.g. Flutterwave, DPO, Pesapal, IremboPay; decided in §19)    | Online tickets and shop                                   |
| Bank                               | BK, Equity, I&M statement files (CSV/MT940) first, APIs later                                 | Reconciliation, landlord payouts                          |
| Tax receipts                       | RRA EBM / VSDC (Virtual Sales Data Controller)                                                | Signed receipt on every taxable sale and credit note      |
| Tax identity                       | RRA TIN lookup                                                                                | Validating suppliers and business customers               |
| SMS                                | Local SMS gateway (e.g. Pindo, Africa's Talking)                                              | OTP, tickets, rent reminders, order status                |
| Email                              | SMTP/API (e.g. SES, Postmark)                                                                 | Receipts, statements, tickets                             |
| WhatsApp                           | WhatsApp Business Cloud API                                                                   | Tickets, order updates, rent reminders                    |
| E-signature                        | Built-in typed or drawn signature with an audit trail first; DocuSign-style provider optional | Leases, management agreements, artist contracts           |
| Maps                               | OpenStreetMap tiles (free)                                                                    | Property map, delivery zones                              |
| Couriers                           | Manual riders first; courier APIs when chosen                                                 | Delivery                                                  |
| Wallet passes                      | Apple Wallet / Google Wallet passes                                                           | E-tickets                                                 |

Rules:

- Provider calls run **outside** database transactions, through the outbox with retries and circuit breakers. That machinery already exists.
- Every inbound webhook is signature-checked, de-duplicated (idempotent) and stored raw for audit.
- When a provider is down, the screen says so plainly ("MoMo is not responding; we will retry"). Staff can always fall back to manual recording, with approval.

---

## 5. Back end: foundation changes

### 5.1 Parties (new, replaces three registers)

- **New tables:**
  - `parties`: person or company; name; phones and emails, encrypted with a blind index; TIN; national ID (encrypted); language; consents
  - `party_roles`: tenant, landlord, ticket buyer, customer, business customer, supplier, contractor, artist, promoter, sponsor, vendor; each with a status and its own extra details
  - `party_contacts`: contact people for a company party
  - `party_addresses`
- **Merged into it:** `real_estate.tenants`, `real_estate.landlords`, `ecommerce.customers`, `ecommerce.suppliers` and ticket buyer fields. Each old table becomes either a role table with only its business-specific columns, or a database view during the change-over (§14).
- Duplicate detection: same phone, email or TIN → suggest a merge. The merge screen keeps a full audit trail.
- Data protection (Rwanda law no. 058/2021):
  - consent per channel
  - a data export for the person
  - anonymise on request, keeping the money records the law requires

### 5.2 Accounts for outside people (new)

- `party_accounts`: sign-in identity for a party. Phone + one-time SMS code by default, email magic link as an alternative, optional password and passkey.
- Its own session cookie, separate from staff sessions.
- Throttled one-time codes, with device memory.
- Permissions for outside users are not roles. **Every query is scoped to the party's own records** (row-level filter by `party_id`, enforced in repositories and tested).
- Invitation flow: staff create a tenant or landlord → they receive an SMS link to activate their account.

### 5.3 Payments (new layer; refactors today's payment code)

- **New tables:**
  - `payment_intents`: purpose (rent invoice, ticket order, shop order, deposit, payout, refund), amount, currency, party, method, status (created → pending → succeeded / failed / expired / cancelled), provider reference, expiry
  - `payment_attempts`
  - `provider_events`: raw webhooks
  - `refunds`
- Every collection, both online and by staff, creates an intent. On success, the payment service calls the existing business service ("rent payment received", "order paid", "tickets issued"), which posts through `LedgerService` as today.
- Today's direct `POST …/payments` routes stay for **manual** payments (cash, bank slip). Internally they become "intent succeeded, method manual", so there's one path and the ledger code stays as it is.
- `momo-requests` (real estate only today) is generalised into payment intents and removed.
- Provider fees are posted automatically to a fees expense account.
- Automatic reconciliation: a provider settlement report or bank statement line is matched to intents, and the existing reconciliation screen shows exceptions only.
- The approvals "Pay now" button stops sending a made-up `PAYNOW-<ref>` reference. It creates a payout intent.

### 5.4 Communications (new; replaces generic notify calls)

- **New tables:**
  - `message_templates`: per company, per event key (e.g. `rent.due`, `ticket.issued`, `order.shipped`), per channel and language (English, Kinyarwanda, French), with variables
  - `messages`: one row per send, with status and delivery report
  - `preferences`: per party and per staff member
- One `CommsService.send(eventKey, party, data)` replaces scattered notification calls. Staff in-app notifications stay as they are and become one more channel.
- Timeline: every message appears on the party's activity timeline.

### 5.5 Locations (new)

- `locations`: a tree of company → site → building/warehouse → floor/zone → room/bin. Uses:
  - **Real estate:** property → block → floor → unit. Today's units gain `location_id`.
  - **Events:** venue → zone → section → row → seat. Venues gain a layout.
  - **E-commerce:** warehouse/shop → bin. Stock is held per location.

### 5.6 Stock costing (change)

- Weighted-average cost per product variant per location, updated on every receipt.
- Cost of goods sold is posted on each sale; returns and write-offs at their cost.
- This replaces the "cost" field being used as a guess. The existing movement types stay.

### 5.7 Catalogue and selling, shared between tickets and shop (merge)

- Tickets and products both become **sellable items** with prices, taxes, holds and order lines.
- **Shared tables:**
  - `price_lists`
  - `promotions` (codes, rules, limits, dates)
  - `holds`: Redis for speed, with Postgres as the record
- The **checkout service** is shared by the shop and the ticket shop: cart → hold → payment intent → order confirmed → fulfil (issue tickets or reserve and ship stock).
- Today's ticket orders (`ticket_sales`) and shop orders (`orders`) stay as separate fulfilment tables, but are created through the one checkout service. Box office and POS use the same service with a "staff till" channel.

### 5.8 Documents and templates (extend)

- `document_templates`: lease, addendum, notices, management agreement, artist contract, offer letter, statement, receipt. Built with Handlebars-style variables and rendered to PDF by a headless renderer in the worker.
- `signatures`: who signed, when, how (typed, drawn or OTP confirmation), document hash. Tamper evidence uses the existing hash approach.
- OCR stays behind its adapter. Receipt capture keeps working manually until a provider is chosen.

### 5.9 Work management (merge)

- Today maintenance tickets, event tasks, requisition follow-ups and approval items are separate.
- Add one `work_items` model (type, assignee, due date, status, location, checklist, photos, time spent), shared by:
  - maintenance jobs
  - inspections
  - event tasks and run-of-show items
  - stock counts
  - deliveries
  - support tickets
- One "My work" view and one field app list everything assigned to a person. Each business keeps its specific fields in its own table, linked to its work item.

### 5.10 Analytics (new)

- A nightly job writes `kpi_snapshots`: per company, business, date and metric, e.g.:
  - occupancy
  - collection rate
  - rent roll
  - tickets sold
  - sell-through
  - gross margin
  - average order value
  - stock cover
- Trends read from snapshots, which are cheap. "Today" figures read live SQL.
- Read-model SQL that today also exists in TypeScript is kept **only** in SQL, with tests against the database.

### 5.11 Clean-up of what exists (remove or fix)

| Item                                                                                          | Action                                                                                                       |
| --------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Hand-written web contracts (`pec_web/src/data/contracts`)                                     | Delete; use the generated `packages/api-client`                                                              |
| `momo-requests` routes                                                                        | Fold into payment intents (old route kept as a redirect for one release)                                     |
| Rules duplicated in SQL and TypeScript (lease standing, slow sales, order totals, stock KPIs) | Keep one version; add database tests                                                                         |
| `properties/cards` offset cursor (a `shortcut`)                                               | Keyset with SQL aggregates                                                                                   |
| The five screens still loading all rows (maintenance, deals, users, contracts, tax returns)   | Server-paged                                                                                                 |
| Approvals context caps (300/200)                                                              | Per-screen reads                                                                                             |
| Idempotency interceptor order warning                                                         | Register it outermost                                                                                        |
| Event budget linking writes finance columns directly                                          | Use a finance service method                                                                                 |
| Audit hash chain serialising all writes per company                                           | Chain in the worker from an append-only queue, so writes stop waiting for each other (keeps tamper evidence) |
| Per-page tab counts and totals on every request                                               | Only on the first page; later pages reuse them                                                               |
| Dead selectors left from the demo removal                                                     | Delete                                                                                                       |
| `.env.example` files                                                                          | You update them (I can't read them); §19                                                                     |

---

## 6. Back end: new modules per business

Each bullet is a module with its tables, endpoints (staff, account or public), jobs and ledger postings. Existing tables named in brackets are extended, not replaced.

### 6.1 Real estate

| Module                                             | Contents                                                                                                                                                                                                                                                   |
| -------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Listings**                                       | `listings` (unit or property, rent/sale price, availability, photos, features, description, status draft/published/let); public search API with filters (district, sector, price, bedrooms, type, furnished, parking); map pins; similar listings          |
| **Leads and viewings**                             | `leads` (source: website, walk-in, phone, referral, listing site), `viewings` (slot, agent, outcome); viewing booking from the public site, with availability slots per agent; reminders                                                                   |
| **Applications**                                   | `applications` (party, unit, income, employer, references, documents, consent), screening checklist, decision with reason; deposit and first rent requested through a payment intent; becomes a draft lease                                                |
| **Leases** [leases]                                | Templates, e-signature, escalation clauses (percentage or step, anniversary), currency (RWF/USD with a fixed or daily exchange rate), break clause, notice period, guarantor, extras (parking, storage), sub-let approvals                                 |
| **Move-in / move-out**                             | `condition_reports` (room by room, photos, meter readings, keys) signed by both sides; move-out comparison; deposit settlement (deductions → statement → refund intent → approval)                                                                         |
| **Billing** [rent_invoices]                        | Service charges (pools, split rules, annual true-up), utilities (meters, readings, rates, re-billing, prepaid token log), extras; one combined monthly tenant statement; payment plans (instalments, promise to pay)                                       |
| **Collections**                                    | Stages (reminder → demand → final notice → legal), letter templates, auto-progression rules, tenant communication log                                                                                                                                      |
| **Notices**                                        | Notice to vacate, rent change, inspection, entry; legal periods; delivery proof (SMS/email receipt, signed copy)                                                                                                                                           |
| **Inspections**                                    | Schedules (move-in, periodic, move-out), checklists, scores, photos, follow-up jobs                                                                                                                                                                        |
| **Maintenance** [maintenance_tickets → work items] | Tenant requests from the account, triage, contractor quotes → approval (landlord approval above their limit) → work order → completion with photos and tenant sign-off → bill matched; service level targets; preventive schedules from the asset register |
| **Contractors**                                    | Party role "contractor": trades, rates, insurance and licence expiry, ratings; contractor field access to their own work orders                                                                                                                            |
| **Assets**                                         | Per property: equipment, warranty, service history, documents                                                                                                                                                                                              |
| **Landlords** [landlords, payouts, commissions]    | Management agreements (fee, services, approval limit, term), landlord approvals in the account, expenses paid on their behalf, statements in the account, withholding/rental income tax summaries per year                                                 |
| **Property compliance**                            | Title (UPI), permits, insurance policies and claims, valuations, property tax per district with due dates                                                                                                                                                  |
| **Sales and developments** [deals]                 | Sales listings, buyer leads, offers, due-diligence checklist, notary and transfer steps, mortgage status, instalment schedules, co-agent commission split, off-plan projects (blocks, reservations, handover)                                              |
| **Owners' associations**                           | Optional: building budgets, contributions per unit, reserve fund (decision §19)                                                                                                                                                                            |

### 6.2 Events and ticketing

| Module                          | Contents                                                                                                                                                                                 |
| ------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Public event pages**          | Listings, event page (artists, schedule, venue map, ticket types, FAQs), "notify me" and waitlist                                                                                        |
| **Checkout** (shared, §5.7)     | Ticket holds (10 min), promo/access codes, quantity caps per buyer, fees shown up front, MoMo/Airtel/card; e-tickets by SMS, email and WhatsApp; wallet passes                           |
| **On-sale protection**          | Waiting room (Redis queue) for big sales, bot limits, a separate cached public API so the staff console is unaffected                                                                    |
| **Seating**                     | Venue layouts with zones/sections/rows/seats, accessible and held seats, seat picker (public + box office), tables for galas                                                             |
| **Ticket life cycle** [tickets] | Transfer to another phone, name change, upgrade, exchange, refund requests (policy per event), resale off by default                                                                     |
| **Pricing**                     | Tiers that change by date or sold count, group pricing, bundles (multi-day, VIP packages)                                                                                                |
| **Agents and resellers**        | Party role "agent": allocations, commission, float, sales by agent, settlement                                                                                                           |
| **Guests and accreditation**    | Guest lists with RSVP and plus-ones, complimentary allowances per requester with approval, accreditation passes (crew, media, artist) with zones and photo badges                        |
| **Entry** [check_ins]           | Gates and zones, re-entry rules, live occupancy and capacity alerts, scan rate dashboard, wristband/RFID codes later                                                                     |
| **Artists**                     | Party role "artist": offers, contracts (fee, deposit, rider, travel), schedule; withholding tax on fees; payments through payout intents                                                 |
| **Promoters and partners**      | Deal terms (revenue share, profit split, guarantee), automatic settlement statement after close, partner sees their settlement in the account                                            |
| **Sponsors and vendors**        | Packages, deliverables checklist, invoices and collection, booth allocation, vendor fees; replaces today's "income line" for sponsorship/vendor fees (migrated)                          |
| **Staff and operations**        | Roster (shifts, roles, rates), staff check-in, casual pay via MoMo payout, run-of-show timeline, equipment and logistics list, permits checklist with documents and expiry, incident log |
| **Series and festivals**        | Event series, multi-day events, day passes                                                                                                                                               |
| **Box office** [box-office]     | Uses the shared checkout as the "till" channel; cash-up with variance and supervisor sign-off                                                                                            |
| **After the event**             | Surveys/NPS, attendance analytics, settlement, lessons (exists)                                                                                                                          |

### 6.3 E-commerce and retail

| Module                                    | Contents                                                                                                                                                                                                                                             |
| ----------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Catalogue** [products, variants]        | Option matrix (size × colour), images (multiple, ordered), rich description, specifications, brand, category tree, tags, barcodes, units of measure and pack sizes, SEO fields, publish to channels (web, POS, WhatsApp)                             |
| **Storefront** (public)                   | Home, category, search with filters, product page, cart, checkout (shared), customer account, order tracking, reviews                                                                                                                                |
| **Pricing and promotions** (shared, §5.7) | Price lists (retail, business customers), scheduled prices, discounts, coupons, bundles, buy-X-get-Y, flash sales, margin guardrails                                                                                                                 |
| **Loyalty and gift cards**                | Points, store credit, gift cards/vouchers (liability posted to the ledger)                                                                                                                                                                           |
| **Point of sale**                         | Till (barcode, quick keys, customer lookup, discounts with approval, split payment, EBM receipt print), shifts and cash-up, offline queue                                                                                                            |
| **Business customers**                    | Credit limits, payment terms, quotes → orders, statements, invoices through finance                                                                                                                                                                  |
| **Inventory** [stock_movements]           | Per-location stock, transfers, bins, reservations for unpaid orders, batches with expiry (FEFO: first to expire, first out), serial numbers, reorder points and suggestions, stock counts (count → variance → approve → post), dead stock and ageing |
| **Purchasing** [purchase_orders]          | Requests for quotation, quote comparison, PO approval by amount, receipts (exists), three-way match with the supplier bill, landed cost (freight, duty, clearing spread over items), supplier returns and credit notes, supplier performance         |
| **Fulfilment**                            | Pick → pack → ship; delivery zones and fees; delivery slots; rider app (route, proof: photo, signature, OTP, GPS), cash-on-delivery reconciliation per rider; click-and-collect; courier adapter                                                     |
| **After-sales**                           | Returns (exists) plus exchanges, warranty claims, repairs, support tickets (work items)                                                                                                                                                              |
| **Channels**                              | WhatsApp catalogue/orders, social shop feeds (product feed file), marketplace export                                                                                                                                                                 |

### 6.4 Shared (all businesses)

- **CRM timeline:** every call, message, payment, document and visit per party
- **Support desk:** tickets from the account or public contact form, routed to the right team, with service levels
- **Calendar:** viewings, inspections, events, deliveries, shifts; Google/Outlook calendar feed (ICS)
- **HR additions:** staff records, leave, attendance, casual workers. Payroll posting with a full PAYE/RSSB split, which also fixes today's simplification.
- **Tax additions:** withholding certificates, rental income tax summaries, VAT return worksheet tested against a real month, CIT provision, district property tax

---

## 7. Front end: design system and approach

### 7.1 One design system, four experiences

- **Source:**
  - today's console tokens (indigo `#4F46E5`, Inter for interface text, a serif for display headlines, the Rwandan pointillist artwork)
  - the component library in `pec_web/src/components/ui`
- Both are moved into `packages/ui` and used by all apps.
- **Public-site layer** (new), taking its _approach_ from the reference landing page in `reference/index.html`, not its brand:
  - large display type
  - generous spacing
  - sticky scroll storytelling sections
  - a logo/partner marquee
  - staggered reveal on scroll
  - FAQ accordions
  - a 64 px header
  - full-bleed imagery
- Motion respects reduced-motion settings. Pages stay fast on low-end Android phones on 3G.
- **Tokens:** colour (brand, neutrals, success/warning/danger/info, one accent per business: real estate, events, shop), type scale (display, headline, title, body, caption), spacing (4-px grid), radius, elevation, motion durations and easings.
- **Business accents:** each business has its own accent and photography style on the public site, so Rentals, Tickets and Shop each feel like a focused product under one PEC brand.

### 7.2 UX rules

- **Public site:**
  - mobile first (most Rwandan traffic is on phones)
  - checkout in three steps or fewer
  - prices always include VAT and fees
  - MoMo is the first payment option
  - account creation optional until after payment ("guest checkout, then claim the account with your phone")
- **Customer account:** one home with role cards ("Your rent", "Your tickets", "Your orders", "Your properties"); the most urgent action first (rent due, event tonight, order arriving).
- **Staff console:**
  - per business, a workspace ordered by life cycle
  - consistent record pages: header (status, key facts, main actions), tabs (Overview, Activity, Money, Documents, Related)
  - pipelines as boards (Kanban): leads, applications, deals, work orders, artist bookings
  - calendars for anything with a time slot
  - bulk actions on every list
- **Every list** keeps today's paging, sorting and filters, and adds saved views.
- **Empty states teach**, since the database now starts empty: each first screen explains what to add first, with a button to do it, or to import from a spreadsheet.
- **Languages:** English first, then Kinyarwanda and French for the public site and account. Staff console English only unless decided (§19).
- **Accessibility:** WCAG 2.2 AA. Keyboard use on the console; screen-reader labels; contrast checked in CI.

### 7.3 Design process (as before)

- Each new or changed screen gets a design prompt, then your generated image goes in `reference/Designed/DES_SNN_*`, then I review it, then I build.
- New screens continue the numbering from **S66**. The screen list is §8–§12; there are about **150 new screens** and **40 reworked** ones.
- Order: design system page first (S66), then the public site shell, then screens in the same order as the delivery phases (§18).

---

## 8. Front end: the public site (`apps/site`)

| Area        | Screens                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| ----------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Company** | S67 Home (hero, three businesses, featured listings/events/products, trust, partners marquee, FAQ, contact) · S68 About · S69 Contact/support form · S70 Legal (terms, privacy, refund policies per business) · S71 404/maintenance                                                                                                                                                                                                                                                                                                                |
| **Rentals** | S72 Rentals home (search bar, featured, neighbourhoods) · S73 Search results (list + map, filters, sort, saved search) · S74 Property page (gallery, units available, amenities, map, nearby) · S75 Unit page (photos, price, availability, book a viewing, apply) · S76 Book a viewing (slots) · S77 Application (multi-step: details → income → documents → consent → pay holding deposit) · S78 Application submitted/status · S79 For sale listings + property for sale page (S79a) · S80 Landlords: "List your property with PEC" (lead form) |
| **Tickets** | S81 Events home (this week, categories, featured) · S82 Event listing (filters: date, category, price, venue) · S83 Event page (artists, schedule, venue, ticket types, FAQs) · S84 Seat/ticket picker (general admission + seat map) · S85 Waiting room · S86 Checkout (details → pay → done) · S87 Order confirmation + e-tickets · S88 Ticket view (QR, wallet pass, transfer)                                                                                                                                                                  |
| **Shop**    | S89 Shop home · S90 Category/search with filters · S91 Product page (variants, gallery, delivery estimate, reviews) · S92 Cart · S93 Checkout (address/zone → delivery slot → pay) · S94 Order confirmation · S95 Order tracking (public link)                                                                                                                                                                                                                                                                                                     |
| **Shared**  | S96 Sign in / claim account (phone → code) · S97 Payment status page (pending MoMo approval on phone, success, failure, retry)                                                                                                                                                                                                                                                                                                                                                                                                                     |

SEO: server-rendered pages, structured data (Event, Product, Residence offers), sitemaps, Open Graph images generated per listing/event/product.

---

## 9. Front end: the customer account (`apps/site/account`)

| Role                                            | Screens                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **All**                                         | S98 Account home (role cards, urgent actions) · S99 Profile, phones, consents, language · S100 Messages (all communication) · S101 Support tickets · S102 Payment methods and history                                                                                                                |
| **Tenant**                                      | S103 My rent (statement, due, pay now, payment plan) · S104 Receipts · S105 My lease (document, sign, renew, notices) · S106 Maintenance requests (new with photos, track, sign off) · S107 Move-out (give notice, inspection booking, deposit settlement view) · S108 Utilities and service charges |
| **Landlord**                                    | S109 Portfolio overview (occupancy, income, arrears) · S110 Statements and payouts · S111 Approvals (repairs, leases over limit) · S112 Property documents and expenses · S113 Tax summary                                                                                                           |
| **Ticket buyer**                                | S114 My tickets (upcoming, past) · S115 Transfer/refund request · S116 Waitlist and alerts                                                                                                                                                                                                           |
| **Shop customer**                               | S117 My orders (track, invoice) · S118 Returns/exchanges · S119 Loyalty and gift cards · S120 Addresses · S121 Business account (credit, statements, quotes)                                                                                                                                         |
| **Supplier**                                    | S122 Purchase orders (confirm, delivery date) · S123 Deliveries and invoices · S124 Quotes (requests for quotation)                                                                                                                                                                                  |
| **Partner** (artist, promoter, sponsor, vendor) | S125 My events and contracts · S126 Settlements and payments · S127 Deliverables/booths                                                                                                                                                                                                              |

---

## 10. Front end: the staff console (reorganised)

### 10.1 New navigation (by life cycle)

```
Home (my work, approvals, alerts)
Real estate
  Overview
  Market      → Listings · Leads · Viewings · Applications
  Lease       → Leases · Move-ins/outs · Notices
  Bill        → Billing (rent, service, utilities) · Payments · Arrears & collections
  Maintain    → Work orders · Inspections · Preventive · Contractors · Assets
  Owners      → Landlords · Agreements · Statements & payouts · Commissions
  Sell        → Sales pipeline · Developments
  Properties  → Properties · Units · Compliance
Events
  Overview
  Plan        → Events · Calendar · Venues & layouts · Artists · Partners
  Sell        → Ticket sales · Promo codes · Agents · Box office
  Run         → Guests & accreditation · Roster · Run-of-show · Check-in · Incidents
  Close       → Settlements · Reports
Shop
  Overview
  Catalogue   → Products · Categories · Price lists · Promotions
  Sell        → Orders · POS · Business customers · Loyalty & gift cards
  Fulfil      → Pick/pack · Deliveries · Riders · Returns
  Stock       → Inventory by location · Transfers · Stock counts · Batches
  Buy         → Purchase orders · Quotes · Suppliers · Landed cost
People (all parties: search, merge, timeline)
Finance · Approvals · Requisitions · Taxes · Contracts · Documents · Reports · Audit · Settings
```

### 10.2 Mapping from today's screens (nothing lost)

| Today                                                                                                                   | Becomes                                                                                                                                                             |
| ----------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Real estate › Properties, Tenants, Leases, Rent, Landlords, Commissions, Maintenance, Sales                             | Properties; People (tenant role) + Lease; Leases; Bill › Payments/Arrears; Owners › Landlords; Owners › Commissions; Maintain › Work orders; Sell › Sales pipeline  |
| Events › List, Event detail, New, Sell, Check-in, Import                                                                | Plan › Events (detail keeps its tabs + new tabs: Seating, Artists, Partners, Roster, Run-of-show); Plan › New; Sell › Box office; Run › Check-in; Settings › Import |
| Shop › Products, Inventory, Orders, Customers, Suppliers, Purchases, Returns                                            | Catalogue › Products; Stock › Inventory; Sell › Orders; People (customer role); People (supplier role) + Buy › Suppliers; Buy › Purchase orders; Fulfil › Returns   |
| Finance, Approvals, Requisitions, Taxes, Contracts, Documents, Reports, Audit, Notifications, Search, Settings, Profile | Kept in place, with additions (payment intents, provider fees, reconciliation by exception, templates, KPI trends)                                                  |

Old URLs redirect to new ones for one release.

### 10.3 New and reworked console screens

- **New (about 60):**
  - **Real estate:** listings editor, leads board, viewings calendar, applications review, condition report, notices, collections board, billing setup (service charges, utilities, meters), inspections, preventive schedules, contractors, assets, agreements, developments
  - **Events:** venue layout designer, seat map holds, artists, partner deals and settlement, promo codes, agents, guest lists, accreditation, roster, run-of-show, incidents, series
  - **Shop:** category tree, price lists, promotions, POS till, business customers, loyalty/gift cards, pick/pack, deliveries/rider dispatch, locations, transfers, stock counts, batches, quotes/requests for quotation, landed cost, three-way match
  - **Shared:** People hub with merge, support desk, calendar, comms templates, provider status, KPI trends
- **Reworked (about 40):** record pages for the new tabs, home/my-work (work items), lists gaining saved views and bulk actions, navigation and command palette (new structure).

---

## 11. Front end: platform owner console (`apps/admin`)

- S150 Sign in (platform, 2FA required)
- S151 Companies (list, create, suspend, plan, modules enabled)
- S152 Company detail (usage, users, health, support session start with reason, read-only by default)
- S153 Provider settings (per company and global: keys, mode, health, logs)
- S154 Platform users and roles
- S155 Platform audit
- S156 System health (API, worker, queues, outbox lag, error rate; links to dashboards)
- S157 Announcements/maintenance banner
- S158 Billing of companies (if PEC is sold to other companies later; decision §19)

---

## 12. Field (mobile) apps (`apps/console/field`, installable, offline)

| App                    | Users                   | Screens                                                                                                                              |
| ---------------------- | ----------------------- | ------------------------------------------------------------------------------------------------------------------------------------ |
| Caretaker / contractor | Caretakers, contractors | S160 Today's jobs · S161 Job (checklist, photos, materials, time, tenant sign-off) · S162 Inspection run · S163 Meter readings round |
| Door                   | Door staff, supervisors | Existing check-in (kept) + S164 gate stats, S165 incident report, S166 accreditation scan                                            |
| Box office / POS till  | Cashiers                | S167 Till (tickets or shop) · S168 Shift open/close and cash-up                                                                      |
| Rider                  | Riders                  | S169 Delivery run (route list) · S170 Delivery proof · S171 Cash-on-delivery handover                                                |
| Stock counter          | Inventory clerks        | S172 Count by bin with barcode scan · S173 Receive goods (PO scan)                                                                   |

- Offline: an outbox in IndexedDB with background sync and conflict rules per action (scans: first wins; counts: latest with approval; photos: upload later).

---

## 13. End-to-end process catalogue

Each process below is built and tested end to end (browser test from the first screen to the ledger). Steps marked **(P)** happen on the public site or in the account; **(S)** in the staff console; **(F)** in a field app; **(J)** in a background job; **(W)** from a provider webhook.

### Real estate

1. **List a unit:** unit vacant (S) → listing with photos (S) → published (P) → enquiries become leads (P→S).
2. **Viewing to lease:**
   - book a viewing (P)
   - viewing done (S/F)
   - application (P), then screening and approval (S)
   - holding deposit paid by MoMo (P, W)
   - lease from template; both sign (P + S)
   - first rent and deposit invoiced and paid (P, W)
   - move-in condition report (F), keys handed over
   - lease active; ledger posted
3. **Monthly billing:** invoices for rent + service charge + utilities (J) → combined statement sent (J) → paid in the account by MoMo (P, W) or recorded at the office (S) → receipt with EBM where required (J, W) → landlord share held (ledger).
4. **Arrears:**
   - late fee (J)
   - reminder (J), then demand letter (S/J), then payment plan (S, P) or final notice (S)
   - legal handover (S)
   - every step is logged on the tenant timeline
5. **Rent escalation:** anniversary approaching (J) → notice generated and sent with the legal notice period (J) → new rent applies (J).
6. **Maintenance:**
   - tenant request with photos (P)
   - triage (S), then contractor quotes (S/P supplier account)
   - landlord approval if over their limit (P)
   - work order (S), then job done with photos (F) and tenant sign-off (P)
   - contractor bill matched (S), then paid (S, payout intent)
   - cost charged to landlord, tenant or PEC (ledger)
7. **Preventive maintenance:** schedule (S) → jobs created (J) → done (F).
8. **Inspection:** scheduled with notice (S/J) → inspection (F) → follow-up jobs (S).
9. **Move-out:**
   - tenant gives notice (P), acknowledged (S)
   - exit inspection against the move-in report (F)
   - final meters (F)
   - deposit settlement statement (S), approved (S), refund paid (payout intent)
   - unit turnaround (work orders), then listed again (flow 1)
10. **Landlord month end:** statement (J) → landlord approves or queries (P) → payout approved and paid (S, W) → commission recognised (ledger) → withholding/rental tax summary (J).
11. **Onboard a landlord:** lead from the public form (P) → management agreement signed (P + S) → properties and units added (S) → landlord account activated (P).
12. **Property sale:** sales listing (S→P) → buyer lead and viewing (P/S) → offer (S) → due diligence checklist (S) → notary and transfer (S) → buyer instalments (P, W) → completion; commission split (ledger).
13. **Off-plan development:** project and units (S) → reservations with deposits (P, W) → instalment schedule (J reminders) → handover (S/F).

### Events and ticketing

14. **Plan:** event created (S) → venue layout chosen (S) → artists booked with contracts (S, P partner account) → partner deal terms (S) → budget (S) → permits checklist (S) → staff roster (S).
15. **On-sale:**
    - ticket types, tiers and promo codes (S)
    - publish (S→P), then "notify me" alerts sent (J)
    - waiting room for big sales (P)
    - seat/ticket selection with a hold (P), then pay with MoMo/card (P, W)
    - e-tickets by SMS, email, WhatsApp and wallet (J)
    - EBM receipt (J, W); ledger posted
16. **Agents:** allocation to an agent (S) → agent sells (S agent access) → settlement (S).
17. **Corporate/block booking:** quote (S) → invoice through finance (S) → paid (P/W or S) → tickets issued to a named list (S/J).
18. **Guests and complimentary tickets:** request (S) → approval against the allowance (S) → invitations sent, RSVP (P).
19. **Ticket changes:** transfer to another phone (P), refund request by policy (P→S approve), payment refunded (W).
20. **Event day:**
    - staff check-in (F)
    - doors open (F)
    - scans with re-entry rules and live occupancy (F, S dashboard)
    - incidents logged (F)
    - box-office sales (F till), then cash-up (F, S sign-off)
21. **Close:**
    - all bills linked (S)
    - sponsor and vendor income collected (S)
    - partner settlement statement (J), approved (S), paid (payout intent)
    - artist fees paid with withholding (S)
    - event profit and loss report
    - survey sent (J)
    - lessons (S)
22. **Postpone/cancel:** new date or cancellation (S) → buyers told (J) → automatic refund or keep (P choice) → refunds paid (W).

### Shop and retail

23. **Catalogue:** product with variants, images and prices (S) → publish to web/POS/WhatsApp (S) → visible (P).
24. **Online order:**
    - cart, then stock hold (P)
    - delivery zone and slot (P), then MoMo/card (P, W)
    - order confirmed, stock reserved (J)
    - pick, pack (F/S), then dispatch to a rider (S)
    - delivery with proof (F), then customer notified (J)
    - EBM receipt; COGS posted (ledger)
25. **Cash on delivery:** delivered, cash collected (F) → rider hands over cash (F/S) → reconciled (S).
26. **POS sale:** till open with float (F) → scan, sell, pay (F) → EBM receipt printed (W) → shift close and cash-up (F, S).
27. **Click and collect:** order (P) → ready (S) → customer collects with a code (F).
28. **Return/exchange:** request in the account (P) → approve (S) → receive and inspect (F/S) → restock or write off → refund or exchange order (W/ledger).
29. **Business customer:** account with credit limit (S) → quote (S) → accepted (P) → order on credit → invoice (finance) → statement (J) → paid (P/W).
30. **Purchasing:**
    - reorder suggestion (J)
    - request for quotation to suppliers (S→P supplier), then quotes compared (S)
    - PO approved by amount (S), then confirmed by the supplier (P)
    - goods received with a scan (F)
    - supplier bill (S), then three-way match (S)
    - landed cost spread (S)
    - paid (payout intent); weighted-average cost updated
31. **Stock count:** count plan by location (S) → counting with barcode scan (F) → variance report (S) → approval (S) → adjustment posted (ledger).
32. **Transfers:** request (S) → dispatch (F) → receive (F) → stock moved per location.
33. **Promotions and loyalty:** promotion created (S) → applied at checkout and the POS (P/F) → points earned and redeemed (P) → liability tracked (ledger).

### Shared

34. **Party onboarding:** any role → duplicate check → consent → account invitation (SMS).
35. **Support:** contact form or account ticket (P) → routed to a team (J) → handled (S) → closed and rated (P).
36. **Data request:** person asks for export or erasure (P) → approved (S) → export or anonymise (J).
37. **Provider outage:** circuit opens (J) → banner on screens (S/P) → manual fallback with approval (S) → recovery and retry (J).

---

## 14. Data migration from today's model

1. Create parties from tenants, landlords, customers and suppliers. Ticket buyers are matched on phone/email. Keep the old ids as `legacy_id`.
2. Add role rows. Switch services to read and write parties. The old tables become views for one release, then are dropped.
3. Generate payment intents (status succeeded, method manual) for every past payment, so history shows in the new screens. Ledger entries are not touched.
4. Units → locations under their property; venues → locations; one default stock location per company with current stock moved to it.
5. Weighted-average cost starts at the current product cost.
6. Maintenance tickets and event tasks → work items (the old ids kept).
7. Sponsorship and vendor income lines → sponsor/vendor records with their received amounts.
8. Every migration is a Drizzle migration with a data step, tested on a copy of the database. Rollback notes are in `docs/ops/runbook.md`.

---

## 15. Security, privacy and compliance

- Separate session cookies and guards for staff, party and platform. CSRF on all three. Phone one-time codes rate-limited per number, IP and device.
- **Party data scoping** is enforced in repositories, with tests that try to read another party's records on every account endpoint.
- **Public API:** no personal data, cached, rate-limited, bot protection on checkout and waiting room (proof-of-work or Turnstile).
- PCI: card data never touches PEC (provider-hosted fields or redirect).
- **Data protection law:** consent records, privacy notice, data export and erasure, a register of processing activities, and a breach response runbook.
- Webhooks: signature check, replay window, raw copy stored for audit.
- **Security checks:** OWASP ASVS L2 for staff and account; ZAP scan in CI against staging (already set up); dependency and secret scans (already set up).

---

## 16. Performance and scale

| Surface            | Target                                                      | How                                                                                                          |
| ------------------ | ----------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------ |
| Public pages       | Fast first paint on 3G (LCP under 2.5 s)                    | Static generation with revalidation; images through a CDN; small JavaScript                                  |
| Public API         | 2,000 requests/s cached                                     | Redis cache + CDN; no per-request session work                                                               |
| Checkout and holds | 500 orders/s at on-sale peak with no overselling            | Holds in Redis (atomic), waiting room, intents written asynchronously, idempotency on every step             |
| Staff API          | Today's target (p95 under 150 ms read / 300 ms money write) | One API process per CPU core; first-page-only counts; principal cache (2 s); audit chain moved to the worker |
| Field apps         | Work offline for a whole shift                              | IndexedDB outbox, background sync                                                                            |

- Load tests: today's k6 suite, plus an on-sale spike, a checkout race (holds), and a public browse mix.

---

## 17. Testing and definition of done

Each feature is done when all of these hold:

1. The screen is designed (DES image reviewed) and built in every state: empty, loading, error, partial, full, mobile.
2. The API endpoint is built with validation, permissions or scoping, idempotency for money, audit, and an OpenAPI entry.
3. The migration is written and tested on a copy of the database.
4. Tests:
   - unit tests for rules
   - service tests against a real database
   - end-to-end API flow tests for each process in §13
   - **browser tests (Playwright)** for each process from the first screen to the result
   - accessibility checks (axe)
5. The provider simulator covers the feature's outside calls, success and failure.
6. Docs are updated: user help text on the screen, runbook for operations, API docs.
7. Lint, type check and build pass; load test where the feature is on a hot path.

---

## 18. Delivery phases

Each phase ends with everything in §17 passing, then a commit per area and a push. Design prompts for a phase's screens come first, as before.

| Phase                                         | Scope                                                                                                                                                                                                                                                                                                  | Main outputs                                                    |
| --------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | --------------------------------------------------------------- |
| **H0 Monorepo and design system**             | Monorepo with history kept; `packages/ui`, `packages/domain`, generated `packages/api-client` (contracts folder deleted); design system page S66; public-site shell; console navigation restructure with redirects                                                                                     | Four app shells running; CI for all                             |
| **H1 Foundation back end**                    | Parties + migration; party accounts (OTP); payment intents + webhooks + simulators; comms with templates; locations; work items; document templates + e-signature; KPI snapshots; clean-up list §5.11                                                                                                  | Old flows still pass on the new foundation                      |
| **H2 Providers**                              | Real adapters + simulators: MoMo, Airtel, card, EBM/VSDC, TIN, SMS, email, WhatsApp, bank files; provider settings and health in the platform console                                                                                                                                                  | Each provider pending → sandbox when credentials arrive         |
| **H3 Platform owner console**                 | S150–S158                                                                                                                                                                                                                                                                                              | Companies, providers and health manageable without the database |
| **H4 Public site + account core**             | S67–S71, S96–S102                                                                                                                                                                                                                                                                                      | Landing, sign-in, account home, messages, support, payments     |
| **H5 Ticketing public + event processes**     | S81–S88, S114–S116, S125–S127; events console additions; seat maps; holds and waiting room; promo codes; agents; guests; accreditation; artists; partners; settlements; roster; run-of-show; incidents; door and till field apps                                                                       | Flows 14–22 pass in the browser                                 |
| **H6 Shop public + retail processes**         | S89–S95, S117–S124; catalogue depth, promotions, loyalty, POS, business customers, locations, transfers, counts, batches, purchasing additions, landed cost, three-way match, fulfilment and rider app                                                                                                 | Flows 23–33 pass                                                |
| **H7 Rentals public + real-estate processes** | S72–S80, S103–S113; listings, leads, viewings, applications, lease templates and signing, condition reports, billing (service, utilities), collections, notices, inspections, preventive maintenance, contractors, assets, agreements, landlord approvals, sales and developments; caretaker field app | Flows 1–13 pass                                                 |
| **H8 Shared processes**                       | People hub and merge, support desk, calendar, HR additions, payroll posting with PAYE/RSSB, tax additions, data-protection requests                                                                                                                                                                    | Flows 34–37 pass                                                |
| **H9 Analytics and polish**                   | KPI trends per business, forecasts (rent roll, event break-even, stock reorder), saved views, bulk actions, Kinyarwanda/French on the public site, accessibility audit, performance work to §16 targets, full load tests                                                                               | All targets measured; final review                              |

Order note:

- H5 (tickets) comes before H6 (shop) and H7 (rentals) because it has the highest revenue and the most technical risk (spikes, holds).
- If rentals matter more to you, H7 can move before H5. The foundations (H0–H2) are the same either way.

Rough size: H0–H2 about 4–5 weeks of agent work; H5–H7 about 3–4 weeks each; H3, H4, H8 and H9 about 1–2 weeks each. Total about 5–6 months of focused work, design included.

---

## 19. Decisions for you (default used if you don't answer)

1. **Monorepo:** merge `pec_server` and `pec_web` into one repo with history. _Default: yes, as a new GitHub repo `pec`; the two old repos archived._
2. **Domains:** `pec.rw` (site + account), `console.pec.rw`, `admin.pec.rw`. _Default: these names, configurable._
3. **Card provider:** _Default: build the adapter interface with Flutterwave first (wide Rwanda support), others later._
4. **EBM type:** _Default: VSDC software integration._
5. **Physical shops and POS:** _Default: yes, POS included._
6. **Seat maps:** _Default: yes, with general admission still the simplest path._
7. **USD leases:** _Default: yes, RWF ledger with the exchange rate stored per invoice._
8. **Off-plan developments and owners' associations:** _Default: developments yes, owners' associations later (optional module)._
9. **Languages:** _Default: English everywhere first; Kinyarwanda and French for the public site and account in H9._
10. **PEC as a product for other companies** (company billing in the platform console): _Default: not now; the console keeps one company per tenant, ready for more._
11. **Ticket resale between buyers:** _Default: off; transfers only._
12. **Phase order:** _Default: H0 → H9 as listed._
13. **`.env.example`:** you update it yourself with the new settings each phase lists (I can't read those files).

---

## 20. Risks

- **Size:** this is about five times the work done so far. Running phases one at a time with tests keeps it safe, but it takes months, not days.
- **Providers:** MoMo, EBM and card accounts need company documents and approval from each provider. Features are complete on simulators, but customers can't really pay until those accounts are live.
- **Migration:** merging tenants, customers and suppliers into parties touches most of the code. It runs behind views with full tests, but it is the riskiest change.
- **Design load:** about 190 screen designs (new + reworked). The design-prompt process works, but it is the slowest step; reusing component patterns keeps it moving.
- **Legal:** lease templates, notice periods, refund policies and data-protection texts need review by a Rwandan lawyer before going live.
