# Architect clean-up list (after A5/A9)
- [x] Importers (A11) → call real-estate/ecommerce/finance services; upload limit 20 MB; body size limit for JSON rows.
- [x] Real estate ticket close → finance bill service; ticket requisition → operations service.
- [x] UPI unique index (partial, company_id+upi).
- [x] Comments: record-level check.
- [x] identity/mailer.ts → @nestjs/mail; me.service notificationPrefs → NotifyService.
- [ ] Read models in memory (events overview, real-estate) → SQL aggregates (C1). (skipped: performance rewrite)
- [x] Event budget category from bill description → bill category column.
- [x] A12: schedule LateFeesService.run, approval escalation, receipt chasers, contract notices, tax deadlines, cleanup; seed incl. first platform owner.
- [ ] Env: SESSION_SECRET, CSRF_SECRET, S3_ACCESS_KEY, S3_SECRET_KEY, PII_KEY, TICKET_QR_SECRET → user updates .env.example. Also SEED_OWNER_EMAIL, SEED_OWNER_PASSWORD, SEED_DEMO_PASSWORD.
- [ ] Single migration via db:generate (create, not rename: platform.sessions, infra.idempotency_records). Includes properties UPI index and bills.budget_category.

# Round 2 (from B phases)
- [ ] /approvals/context returns user directory, suppliers, property names to any signed-in user → scope by permission (minimal fields).
- [ ] Requisition list: server cursor paging instead of loading all pages; context cap 300/200 and refetch on every page → split into per-screen reads.
- [ ] Non-requisition approval cards: per-type lines + pay-now.
- [ ] Seed: port generated demo history (rent months, ticket sales, expenses, customers, bills, documents).
- [ ] Event budget actuals: link bills to events (sourceType 'event').
- [ ] Cross-cutting: server `sort` + filters on all list endpoints; web lists → use-cursor-list server mode (RE, ops lists load all pages).
- [ ] Cross-cutting: If-Match/version on edits (web client sends, server checks) — B5/B6 send none.
- [ ] Document version number on server (version label hidden in api mode).
- [ ] RE payments: default account auto-picked by method — confirm with user.
- [ ] Remaining direct demo reads (db.events etc.) in home my-work, requisition forms, global search, documents → sweep all `useDb()/getDb()` outside data/demo (B10).
- [ ] Events: buyer email + email updates; real "resend SMS"; supervisor phone in check-in context.
- [ ] Notifications screen api mode: wire quick approve + rent reminder (approvals/RE APIs) instead of empty store.
- [ ] Invite form @pec.rw restriction → company domain/any; "last changed by" + settings-nav sublines; report export history; lists 1,000-row cap.

## Round 2 — server core
Built; `tsc --noEmit` only, not run.
- [x] /approvals/context: without users permission, only people named in the payload plus possible approvers.
- [x] Requisition list: keyset cursor + sort; status/dept/q/from/to filters (server side only; web paging still to do).
- [x] Sort + keyset cursor: requisitions, bills, invoices, transactions, contracts, documents, audit log, users, tax returns, approvals, platform companies/users. Fixed reference lists and chronological feeds (notifications, drafts, comments, login events, role versions) left as they are.
- [x] If-Match on ledger accounts, setup money accounts, budgets, month-close tasks, reconcile actuals, document link, contract owner, role limit/grants, setup company/taxes. Not on own preferences, setup step flags, report schedules, RSSB number (no single record to clash).
- [x] Document version: `docVersion` was already returned by every documents read; web work only.
- [x] Approvals inbox: per-type `detail` lines and `canPayNow`.
- [x] Invite: server never restricted the domain; web copy only.
- [x] Report export history.

# Round 2 — domains (real-estate, events, ecommerce)
- [x] C1: overviews, dashboards, lists and reports aggregate in SQL; real-estate records load only within a property / landlord / lease scope (`real-estate/queries.ts`, `ecommerce/queries.ts`).
- [x] Keyset cursors, `sort`, filters and search on the lists (`real-estate/keyset.ts`; move to shared/pagination.ts). Pickers stay whole: venues, assignees, sellable, setup-options, expiring; event history keeps its latest 200.
- [x] If-Match on the remaining edit commands.
- [x] Event budget actuals: link / unlink bills (sourceType 'event').
- [x] Events: buyer email + email updates, resend SMS, supervisor phone.
- [x] RE payments: optional `accountId`, checked against the method.
- [ ] Migration (db:generate): `events.ticket_sales.buyer_email` and the new indexes.
- [ ] Web: send `sort`/`q`/If-Match, handle the paged suppliers list, new event endpoints.
- [ ] SQL twins of pure rules (standing, slow sales, order total/VAT, stock KPIs) have no database test.
