# PEC business gap analysis: real estate, events and ticketing, e-commerce

Status: analysis only, nothing built. Written 2026-12-23 from the code as pushed (pec_server, pec_web) and from how these businesses normally run in Rwanda.

Legend: ✅ built end to end (screen + API + database) · 🟡 partly built or simplified · ❌ missing

---

## 0. Summary

PEC already runs the **back office** of all three businesses well. Each business can record its main activity and post it to the books:

- **Real estate:** properties, units, tenants, leases, rent, landlord payouts and commissions
- **Events:** event setup, ticket types, box office, check-in and the event budget
- **E-commerce:** products, stock, orders, purchase orders and returns

Underneath all three are finance, approvals, audit, tax, documents and roles. What is missing falls into five groups:

1. **The people outside the company have no way in.** Tenants, landlords, ticket buyers, shop customers, suppliers, vendors and sponsors can't use the system themselves; staff type everything for them. Real businesses of this kind run on self-service: a tenant portal, an online ticket shop, a web storefront, a landlord statement portal.
2. **Whole processes are missing inside each business.** The biggest:
   - **Real estate:** the leasing pipeline (vacancy to signed lease), inspections, utilities and service charges, and the deposit refund at move-out
   - **Events:** seating and capacity plans, the online ticket channel, promoter and artist settlement, vendors and sponsors as real records, and staff rosters
   - **E-commerce:** the online storefront, a point of sale, multi-location stock, delivery management, promotions and pricing, and costing by FIFO or weighted average
3. **Real-world connections are still simulated.** MoMo, Airtel, card payments, RRA's EBM invoicing, bank feeds, SMS and email are mocks. Without them nothing is collected, invoiced or delivered for real.
4. **Some foundations should change before more is built on them.** These are described in §1.
5. **There are almost no analytics, forecasting or mobile field tools.** For example: occupancy trends, rent-roll forecasts, event break-even, product sell-through, ABC inventory analysis, and offline phone use for caretakers, door staff and riders.

My overall estimate is that PEC covers about 55–60% of what a complete management system for these three businesses needs. The back office is about 85% complete, the outward-facing side about 5%, and the deeper processes 40–60%.

---

## 1. Foundation: what to change in the approach

| #   | Today                                                                                           | Problem                                                                                                             | Better                                                                                                                                                                                                                                               |
| --- | ----------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| F1  | One staff app. Everyone outside the company is a record, not a user                             | Tenants, landlords, buyers, customers and suppliers can't log in, so staff do all data entry and answer every query | Add an **external party identity**: separate portal accounts, sign-in by phone + OTP, each scoped to their own records. Same server, separate permissions (`portal:*`), separate front ends (tenant/landlord portal, public ticket shop, storefront) |
| F2  | Payments are recorded after the fact (staff type "received 500,000 via MoMo")                   | No payment collection, no automatic matching, mistakes and fraud are possible                                       | A **payment gateway layer**: MoMo/Airtel collection requests, card checkout, provider webhooks to the existing `momo-requests` flow, automatic reconciliation into the ledger. One `PaymentIntent` model shared by rent, tickets and orders          |
| F3  | Each business has its own "customer" (tenant, ticket buyer, shop customer)                      | The same person appears three times. No single history, no cross-selling, data-protection requests are hard         | A **shared party/contact register** (person or company, phones, emails, TIN, consent), with role links: tenant, buyer, customer, landlord, supplier, vendor, sponsor                                                                                 |
| F4  | Products have one stock figure; events and properties have no locations                         | Real shops have a warehouse, shop floor and returns; venues have zones; estates have blocks and floors              | A **location model**: warehouse/bin for stock, venue/zone/section/seat for events, property/block/floor/unit for real estate                                                                                                                         |
| F5  | Stock value is not costed by layer                                                              | Wrong gross margin when buying prices change; RRA expects consistent costing                                        | **Weighted-average (or FIFO) costing** on every stock movement, posted to cost of goods sold (COGS)                                                                                                                                                  |
| F6  | Notifications are generic and only go to the log                                                | Not delivered; no templates per business; no customer communication history                                         | A **communication centre**: SMS, email and WhatsApp templates per event (rent due, receipt, ticket, order shipped); sends go through the outbox and are logged per party; opt-out handling                                                           |
| F7  | Reports are fixed screens                                                                       | Managers can't ask new questions or schedule data extracts                                                          | **Analytics layer**: read-only reporting views, scheduled exports, KPI snapshots stored monthly so trends are cheap                                                                                                                                  |
| F8  | Field work assumes a desktop                                                                    | Caretakers, door staff and riders work on phones with weak signal                                                   | **Mobile-first, offline-capable screens** (a PWA): maintenance jobs, check-in (already partly offline), delivery proof (photo, signature, GPS)                                                                                                       |
| F9  | Speed tested to about 200–260 requests a second per process                                     | Fine for staff; not for a public ticket sale where 5,000 people hit "buy" at the same second                        | For public sales: a **queue/waiting room**, ticket inventory reserved in Redis with a hold timeout, and the ticket shop separated from the back office so a sale spike can't slow staff down                                                         |
| F10 | One company per tenant; departments are fixed (real estate, events, e-commerce, finance, admin) | Adding a fourth business line (e.g. hospitality) means code changes                                                 | Make **business lines a configuration**: department templates, enabled modules per company, feature flags                                                                                                                                            |

F1, F2 and F3 matter most: most of the missing processes below depend on them.

---

## 2. Real estate (property management and brokerage)

### 2.1 Stakeholders

PEC property team (manager, leasing officer, rent collector, maintenance coordinator, caretakers/security on site), landlords (owners PEC manages for), tenants (people and companies), buyers and sellers (brokerage), contractors/artisans, finance, RRA (rental income tax, VAT on commercial rent), the district/sector (property tax, permits), utility companies (REG, WASAC), and banks (mortgages for buyers).

### 2.2 What exists ✅

- **Portfolio:**
  - ✅ properties (apartments, houses, offices, commercial, mixed), units (studio to shop), unit status (maintenance, reserved), archive and restore
  - ✅ property cards with occupancy, rent, amount collected and amount overdue
- **Landlords:**
  - ✅ landlord register
  - ✅ commission rules per landlord or property
  - ✅ monthly statements
  - ✅ payouts, with approval, paid by bank or MoMo
  - ✅ commission adjustments, with approval
- **Tenants and leases:**
  - ✅ tenant register (person or company), with phones encrypted
  - ✅ leases: draft → active → ended/terminated; monthly, quarterly or yearly billing
  - ✅ renew and end a lease
  - ✅ lease expiry list
  - ✅ setup options
- **Rent:**
  - ✅ rent invoices (rent, late fee, deposit)
  - ✅ payment recording, choosing the account
  - ✅ MoMo payment requests (simulated provider)
  - ✅ receipts, with reversal
  - ✅ arrears list with days late
  - ✅ bulk reminders
  - ✅ late fees calculated daily by a background job
- **Maintenance:**
  - ✅ tickets: category, priority, status open → assigned → in progress → done, with who pays (landlord, tenant or PEC)
  - ✅ undo
  - ✅ closing a ticket creates a bill
  - ✅ a requisition can be raised from a ticket
- **Brokerage:**
  - ✅ deals for rent or sale (plot, house, apartment, commercial): listed → offer → under contract → completed/withdrawn
  - ✅ buyer payments
  - ✅ sale commission
- **Finance links:**
  - ✅ every receipt, payout and commission posts to the ledger
  - ✅ deposits held in their own account (2600)
  - ✅ landlord money held separately (2610)
- **Import:** ✅ tenants and properties from spreadsheets

### 2.3 What is missing

**Leasing pipeline (vacancy to move-in)**

- ❌ Listings and marketing for vacant units: photos, description, price, availability date, publishing to a website or listing sites
- ❌ Prospects and enquiries: a lead register, enquiry source, viewing appointments with a calendar, follow-ups
- ❌ Rental applications: application form, ID/passport and employer details, references, screening checklist, approve or decline with a reason
- ❌ Lease document generation from templates (standard lease, commercial lease, addenda), e-signature or signed-scan upload, witness and stamp
- ❌ Move-in checklist: keys, meter readings, inventory of fittings, photos, condition report signed by the tenant
- 🟡 Deposits: they are invoiced and held, but there's no deposit ledger per tenant (held, deductions, refund) and no interest or holding rules

**During the tenancy**

- ❌ Service charges and shared costs: estate service charge, security, cleaning, garbage, generator fuel, split by unit size or a fixed share, with an annual true-up
- ❌ Utilities: meter register (REG electricity, WASAC water), meter readings, re-billing to tenants, prepaid token tracking, utility bills paid on the tenant's behalf
- ❌ Rent escalation: an annual percentage or fixed step written into the lease and applied automatically on its anniversary, with a notice letter
- 🟡 Rent in foreign currency (USD commercial leases common in Kigali): money is RWF only; there's no exchange-rate handling
- ❌ Payment plans and arrears agreements: an instalment schedule for an indebted tenant and promise-to-pay tracking
- ❌ Collections escalation: reminder → formal demand letter → final notice → legal handover, with letter templates and a tracked stage
- ❌ Tenant communication log: every call, SMS and visit recorded against the tenant
- ❌ Complaints and requests from tenants beyond maintenance (noise, neighbours, parking)
- ❌ Notices: notice to vacate, notice of rent increase, inspection notice, with legal notice periods and delivery proof
- ❌ Sub-letting and assignment approvals; additional occupants
- ❌ Parking bays, storage and other leasable extras as rentable items

**Inspections and maintenance**

- ❌ Routine and periodic inspections (quarterly, move-in, move-out), with a checklist per room, photos and a score
- ❌ Preventive maintenance schedules: lifts, generators, water pumps, fire equipment, painting cycles
- ❌ Contractor register: trades, rates, insurance and licence expiry, performance rating
- ❌ Quotes and work orders: request quotes, compare, approve, issue a work order, contractor completes it, invoice matched
- ❌ Service level targets: response and resolution time by priority, breach alerts
- ❌ Caretaker mobile app: offline job list, photos, materials used, tenant sign-off
- ❌ Asset register per property: equipment, warranty and service history

**Move-out**

- ❌ Notice handling, final meter readings, exit inspection against the move-in report
- ❌ Deposit settlement: deductions for damage, unpaid rent and utilities; a refund statement; refund payment with approval
- ❌ Unit turnaround: cleaning and repairs before the unit is ready, then automatically marked vacant and listed

**Landlord side**

- ❌ Landlord portal: statements, payouts, occupancy, maintenance approvals, documents
- ❌ Management agreement: term, fee, services included, approval limits (e.g. "repairs under 200,000 RWF without asking"), renewal
- ❌ Landlord approval of large repairs: request → landlord approves or declines → work goes ahead
- ❌ Landlord expenses paid by PEC and deducted from the payout (property tax, insurance, repairs)
- 🟡 Withholding tax on rent paid to individual landlords, and rental income tax summaries for the landlord's RRA filing
- ❌ Property budgets and reserve funds; owners' association (syndic) budgets for apartment blocks

**Ownership-side assets and compliance**

- ❌ Property documents: title deed (UPI), permits, insurance, valuation, with expiry tracking (partly covered by Documents)
- ❌ Property tax / fixed asset tax due per district, and payment tracking
- ❌ Insurance policies per property and claims
- ❌ Valuations and market rent comparisons

**Brokerage / sales**

- 🟡 Deals exist, but these are missing:
  - a sales listings website
  - buyer leads
  - viewings
  - offer letters
  - due diligence checklist (title search, land authority transfer, notary)
  - mortgage/bank liaison
  - an off-plan or instalment sales schedule
  - agent commission split between co-agents
- ❌ Developer projects (off-plan): blocks and units for sale, reservations, instalment schedules, handover

**Analytics**

- ❌ Occupancy and vacancy trend, average days vacant, tenant turnover rate
- ❌ Rent roll forecast (next 12 months), rent reviews coming up, collection rate per month
- ❌ Net operating income (NOI) per property, return on investment (ROI), yield
- ❌ Arrears ageing by property and landlord; maintenance cost per unit

---

## 3. Events and ticketing

### 3.1 Stakeholders

PEC events team (manager, coordinator, production lead, marketing), promoters and partners, artists and their management, venues, vendors/suppliers (sound, stage, catering, security), sponsors, ticket buyers and attendees, corporate clients (block bookings), door staff and gate supervisors, box-office cashiers, RRA (VAT on tickets, withholding on artist fees), Rwanda Development Board (RDB) and local authorities (event permits, noise), police and medical services (safety).

### 3.2 What exists ✅

- **Setup:**
  - ✅ events with categories (concert, sport, gala, festival, corporate, conference) and a step-by-step setup
  - ✅ venue register
  - ✅ ticket types with quantity limits and pause
  - ✅ price suggestions
  - ✅ publish, duplicate, postpone, cancel, close, delete and restore
- **Selling:**
  - ✅ box office with a cashier shift
  - ✅ sales channels: box office, online, MoMo link, corporate, imported, complimentary
  - ✅ corporate orders paid later (mark paid)
  - ✅ refunds
  - ✅ ticket codes with a QR secret
  - ✅ resend by SMS (simulated)
  - ✅ buyer email
- **Entry:**
  - ✅ check-in list and context
  - ✅ scan with "already used" detection
  - ✅ offline check-in sync
  - ✅ doors open
  - ✅ undo a check-in
- **Money:**
  - ✅ event budget lines by category (venue, production, marketing, staffing, catering, logistics, security)
  - ✅ linked bills give actual costs
  - ✅ other income (sponsorship, vendor fees) marked received
  - ✅ VAT split on tickets
  - ✅ post-event report and history
- **Team:** ✅ tasks with assignees, receipts collected from staff, documents, lessons learned
- **Communication:** ✅ bulk SMS or email messages to buyers (simulated)

### 3.3 What is missing

**Public selling (the largest gap)**

- ❌ A public ticket shop: event pages, a cart, checkout with MoMo/Airtel/card, instant e-ticket by SMS, email and WhatsApp with QR, and an Apple/Google Wallet pass
- ❌ Inventory holds during checkout (seat or quantity reserved for about 10 minutes), oversell protection at high concurrency, and a waiting room for big on-sales
- ❌ Promo codes and discounts: early bird by date or quantity, group discounts, access codes for presales, partner codes
- ❌ Dynamic tiers: automatically move to the next price tier when a tier sells out or on a date
- ❌ Resellers and agents (supermarkets, MoMo agents) selling on commission, with float and settlement
- ❌ Ticket transfer to another person; name change; resale or exchange with a fee
- ❌ Customer accounts: order history, re-download tickets, refund requests
- ❌ Anti-fraud: velocity limits, a blacklist, a per-buyer cap per event

**Seating and capacity**

- ❌ Seat maps (sections, rows, seats; accessible seats; held and killed seats), seat selection at purchase and at the box office
- ❌ Zones and capacity per gate or area (VIP, VVIP, regular), maximum capacity per safety permit, live occupancy count
- ❌ Tables for galas and corporate dinners: table plans and guest seating

**Guests and access**

- ❌ Guest lists and invitations (artist guests, media, sponsors) with RSVP and plus-ones
- ❌ Accreditation: staff, crew, artist and media passes, with zones allowed per pass and photo badges
- 🟡 Complimentary tickets exist as a channel, but there's no complimentary allowance or approval per requester
- ❌ Wristbands/RFID for festivals; re-entry rules; cashless top-up at the event
- ❌ Gate dashboard: scans per minute per gate, live attendance, and a no-show rate

**Artists, promoters and partners**

- ❌ Artist booking: offer, contract (fee, deposit, rider), travel and accommodation, performance schedule
- ❌ Withholding tax (15%) on artist and service fees; foreign-artist tax handling
- ❌ Promoter/partner deals: revenue share or profit split, co-promoter settlement statement after the event
- ❌ A sponsor register as real records: sponsorship packages and tiers, deliverables (logo placement, booths), invoicing and collection tracking. Today it's just an income line.
- ❌ Vendor/exhibitor management: booth allocation and fees, vendor contracts, power and space needs

**Operations**

- ❌ Run-of-show: a minute-by-minute timeline for the event day
- ❌ Staff rostering: shifts, roles, check-in of staff, pay rates, and casual-worker payments by MoMo
- ❌ Equipment and logistics: hired equipment list, delivery and return times, a damage log
- ❌ Permits and compliance: event permit, noise permit, police notification, insurance; checklist with expiry and document upload
- ❌ Incident log: security, medical, lost and found
- ❌ A recurring event series or season (e.g. a monthly event), multi-day festivals with day passes and bundles

**Money and reporting**

- 🟡 Event profit and loss exists, but these are missing:
  - break-even analysis (tickets needed at current prices)
  - a live forecast versus budget during sales
  - a settlement report per partner
- ❌ Cash-up per box-office shift, with variance and supervisor sign-off (only partly done in the shift view)
- ❌ Sales analytics: sales curve by day, channel mix, promo code performance, buyer geography and repeat buyers
- ❌ Post-event surveys and NPS (net promoter score)

---

## 4. E-commerce (online and offline retail)

### 4.1 Stakeholders

Store manager, sales associates, customer service, inventory clerk, dispatch officer/riders, finance, customers (retail and business), suppliers (local and import), clearing/forwarding agents (imports, customs at the Rwanda Revenue Authority), couriers and delivery partners, payment providers, RRA (EBM receipts, VAT).

### 4.2 What exists ✅

- **Catalogue:**
  - ✅ products in 5 categories, with variants, price, cost and stock
  - ✅ undo, archive and duplicate
  - ✅ inventory list with stock gaps and overstock
  - ✅ sellable list
- **Stock:**
  - ✅ stock movements: opening, sale, receive, adjust, return, write-off, cancel
  - ✅ stock adjustments with reversal
- **Customers and suppliers:** ✅ registers with order history, amount spent and amount unpaid
- **Orders:**
  - ✅ draft → place → status changes, with undo
  - ✅ payments and a payment link (simulated)
  - ✅ rider assignment
  - ✅ delay notice
  - ✅ notes
  - ✅ cancel
  - ✅ VAT split
- **Returns:**
  - ✅ request → approve → receive → complete or reject
  - ✅ return window
  - ✅ refund through finance, with returns and allowances (4290)
- **Purchasing:**
  - ✅ purchase orders: draft → submit → receive (partial receipts)
  - ✅ problems on receipt (short or damaged)
  - ✅ cancel
- **Reports:** ✅ shop overview and reports
- **Import:** ✅ products from spreadsheets

### 4.3 What is missing

**Selling channels**

- ❌ An online storefront: catalogue, search, filters, cart, checkout, customer accounts, order tracking, and a MoMo/Airtel/card checkout with webhooks
- ❌ A point of sale (POS) for physical shops:
  - barcode scanning
  - quick sale
  - cash drawer and shift open/close
  - discounts with approval
  - split payment
  - receipt printing with the EBM signature
  - an offline mode
- ❌ Marketplace and social selling: WhatsApp catalogue/orders, Instagram/Facebook shop sync, Jumia-style marketplace listings
- ❌ Business (B2B) customers: price lists per customer, credit limits, terms (net 30), quotes → orders, statements

**Pricing and promotions**

- ❌ Discounts and promotions: percentage or amount off, buy X get Y, bundles, coupon codes, flash sales with a time window
- ❌ Price lists and scheduled price changes; minimum price and margin guardrails
- ❌ Loyalty points, store credit, gift cards and vouchers

**Catalogue depth**

- 🟡 Variants exist, but there are no option matrices (size × colour), multiple images, rich descriptions, specifications or SEO fields
- ❌ Barcodes (EAN), brands, a multi-level category tree, tags
- ❌ Units of measure and pack sizes (sell by piece, buy by carton)
- ❌ Batches and expiry dates (groceries, beauty); serial numbers and warranty (electronics)

**Inventory and warehouse**

- ❌ Multiple locations (warehouse, shop floor, second branch) and transfers between them
- ❌ Bin and shelf locations; pick lists; packing
- ❌ Reorder points and reorder suggestions from sales velocity; automatic draft purchase orders
- ❌ Stock takes and cycle counts: count sheets, a variance report, approval, then posting
- 🟡 Stock costing: there's no weighted-average or FIFO costing, so COGS and margin are approximate (see F5)
- ❌ Reservations: stock held for unpaid or pending orders so it can't be oversold
- ❌ Dead stock and ageing analysis; shrinkage tracking

**Purchasing and suppliers**

- ❌ Supplier quotes and requests for quotation (RFQ); price comparison
- ❌ Three-way match: purchase order ↔ goods received ↔ supplier invoice (bills are separate today)
- ❌ Import costing (landed cost): freight, insurance, customs duty, clearing fees spread over the items received
- ❌ Supplier performance: lead time actual vs promised, fill rate, defect rate
- ❌ Supplier returns (return to vendor, RTV) and credit notes

**Fulfilment and delivery**

- 🟡 A rider can be assigned to an order, but these are missing:
  - delivery zones and fees
  - route planning
  - a delivery slot or time window
  - proof of delivery (photo, signature, OTP)
  - cash-on-delivery reconciliation per rider
  - a courier partner integration
- ❌ Click-and-collect (pick up in store)
- ❌ Customer notifications at each order stage (confirmed, packed, out for delivery, delivered)

**After-sales**

- 🟡 Returns exist, but exchanges, warranty claims, repair tracking and a customer support ticket system are missing
- ❌ Customer reviews and ratings

**Analytics**

- ❌ Sales by product, category, channel and hour; basket size and average order value; conversion rate (online)
- ❌ Gross margin by product and category (needs F5); ABC analysis; sell-through rate; stock cover in days
- ❌ Customer lifetime value, repeat purchase rate, cohort retention

---

## 5. Cross-cutting gaps (all three businesses)

| Area           | Exists                                                     | Missing                                                                                                                                                        |
| -------------- | ---------------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Payments       | Recording, account choice, MoMo request (simulated)        | Real MoMo/Airtel/card collection and payout APIs, webhooks, automatic reconciliation, payment-provider fees posted automatically, refunds through the provider |
| RRA EBM        | Simulated adapter                                          | Real EBM/VSDC integration: signed receipts on every sale (tickets, orders, rent for VAT-registered landlords), credit notes, receipt QR printing               |
| Tax            | VAT 18%, PAYE/RSSB tables, tax returns list, deadlines job | Withholding certificates, rental income tax per landlord, VAT return worksheet validated against a real month, CIT provisioning, district property tax         |
| Communication  | Notification centre, log-only SMS/email                    | Real SMS/email/WhatsApp providers, templates per business, delivery reports, opt-out handling, per-party communication history                                 |
| Documents      | Upload, versions, links, folders                           | Templates (leases, offer letters, contracts), PDF generation, e-signature, OCR auto-fill (simulated today)                                                     |
| CRM / parties  | Separate tenants, buyers, customers                        | Shared contact register (F3), duplicates merging, consent and data-protection requests (Rwanda's data protection law, 2021)                                    |
| HR             | Users, roles, payroll calculation                          | Staff records, leave, attendance, casual staff (events), performance; payroll posting with PAYE/RSSB split                                                     |
| Approvals      | Requisitions, refunds, payouts, adjustments, delegation    | Landlord approvals (external), discount approvals at POS, complimentary-ticket approvals, purchase-order approval by amount                                    |
| Analytics      | Fixed reports and dashboards                               | KPI snapshots, trends, forecasts, scheduled exports, custom report builder                                                                                     |
| Mobile/offline | Check-in offline sync                                      | Caretaker, rider and door-staff mobile flows; PWA install; camera/barcode scanning                                                                             |
| Integrations   | Mocks                                                      | Bank feeds (BK, Equity), accounting export, Google/Outlook calendar, WhatsApp Business, courier APIs                                                           |
| Public faces   | None                                                       | Tenant/landlord portal, ticket shop, storefront, supplier portal                                                                                               |

---

## 6. Suggested build order (when you give the go-ahead)

Each phase is useful on its own and ends with tests and a pushed release.

| Phase                          | Content                                                                                                                                                                                                     | Why first                                                                             |
| ------------------------------ | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------- |
| G1 Foundations                 | Shared party register (F3), portal identity with phone OTP (F1), PaymentIntent and the provider webhook layer (F2), communication centre with templates (F6), locations (F4), weighted-average costing (F5) | Everything below depends on these                                                     |
| G2 Real providers              | MoMo/Airtel collection and payout, card gateway, EBM/VSDC, SMS/email/WhatsApp                                                                                                                               | Without them nothing is actually collected or receipted. Needs your provider accounts |
| G3 Ticket shop                 | Public event pages, checkout, holds, promo codes, e-tickets, transfers, waiting room, seat maps                                                                                                             | The largest missing revenue channel; it gives the business a public face              |
| G4 Storefront + POS            | Online shop, POS with EBM receipts, promotions, multi-location stock, delivery management                                                                                                                   | The second public revenue channel                                                     |
| G5 Tenant and landlord portals | Pay rent, see statements, maintenance requests, documents, landlord approvals                                                                                                                               | Cuts most of the staff's manual work                                                  |
| G6 Real-estate processes       | Leasing pipeline, inspections, utilities and service charges, escalation, move-out deposit settlement, contractors and work orders, preventive maintenance                                                  | Completes the property life cycle                                                     |
| G7 Event processes             | Artists and promoter settlement, sponsors and vendors as records, accreditation, guest lists, staff roster, run-of-show, permits, incidents                                                                 | Completes the event life cycle                                                        |
| G8 Retail processes            | Stock takes, reorder suggestions, three-way match, landed cost, batches/serials, B2B price lists and credit, exchanges and warranty                                                                         | Completes the retail life cycle                                                       |
| G9 Analytics + mobile          | KPI snapshots, forecasts, per-business analytics, mobile/offline field apps                                                                                                                                 | Makes the data useful for management                                                  |

Rough size: G1 about 2–3 weeks of focused agent work; G3 and G4 the largest (about 3–4 weeks each); the rest about 1–2 weeks each. Design (screens) comes first in each phase, as before.

---

## 7. Decisions needed from you before building

1. **Public faces:** should the ticket shop, storefront and portals be part of `pec_web`, or a separate public site (recommended: separate Next.js app on its own domain, sharing the API)?
2. **Payment providers:** which accounts will you open? (MTN MoMo API, Airtel Money, a card gateway such as Flutterwave/DPO/Stripe where available)
3. **EBM:** is PEC VAT-registered, and is the device type EBM software (VSDC) or hardware?
4. **Physical shops:** does e-commerce include physical shops (needs POS), or online only?
5. **Seat maps:** are seated events planned (needs a seat-map designer), or general admission only?
6. **Foreign-currency leases (USD):** needed?
7. **Off-plan/developer sales:** in scope?
8. **Priorities:** confirm or reorder G1–G9.
