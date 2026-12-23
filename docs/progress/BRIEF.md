# Builder brief (all module agents)

Read before coding: `AGENTS.md`, `docs/backend-plan.md`, `docs/progress/A0.md`, `A2.md`, `A3.md`, your catalog section in `docs/analysis/endpoint-catalog.md` (plus §12 selectors, §13 rules, §14 entities), `.claude/skills/nestjs-feature`, `nestjs-data`.
Behaviour reference: `../pec_web/src/data/api/<module>.ts`, its `*-flow.test.ts`, `../pec_web/src/domain/*`, `../pec_web/src/data/selectors/*`. Reproduce every rule the demo enforces.

## Rules

- BUILD ONLY. No lint, tests, nest build, boot or migrate. One `pnpm tsc --noEmit` at the end is fine (other agents edit concurrently; fix only errors in your files). No commits. Never read `.env*`.
- Do NOT run `pnpm db:generate`; the architect generates one migration at the end. Edit only your own schema file(s) under `src/database/schema/`.
- Own only your folders. A change needed elsewhere: make it minimal and list it in your progress file.
- Feature folder: controller (HTTP only) / service (rules) / repository (queries, maps rows) / `*.schemas.ts` (zod in+out) / module / `*.service.spec.ts` (write, don't run).
- Every route: `@Can(module, action)` or `@SignedIn()`; record-level checks with `assertCan(user, …, {department, ownerId, amount})` in services.
- All writes in `TxService.withTx`; `AuditService.record` on every write; `@Idempotent()` on money/stock/ledger commands (catalog marks them); `If-Match`/version → 409 on stale edits; state changes as command routes (`POST /x/:ref/approve`).
- Money `bigint` via `Money`; JSON strings. Lists: `pageQuerySchema` + `toPage`. Refs via `NumberingService.next`. Errors: `AppError`.
- Ledger writes ONLY via `LedgerService.post(tx, entry)` from `src/finance/ledger/ledger.service.js` (built by the finance agent; signature in `docs/progress/A5.md` or below).
- Approvals: `ApprovalsService.submit` + register an `ApprovalSubjectHandler` in `onModuleInit`.
- Side effects (notify, mail, reminders) via `OutboxService.enqueue` or `NotifyService.notify(tx, …)`; never await outside calls inside a tx. Adapters from `shared/adapters/adapters.js`.
- Index searchable records with `SearchService.index(tx, doc)`.
- Undo in the demo becomes a reversing command with a time window.
- Read models (dashboards, KPIs, aging, reports) as server endpoints.
- Register your module in `src/app.module.ts` (and `worker.module.ts` if it has outbox handlers/jobs).

## LedgerService contract (fixed — finance implements, others call)

```ts
post(tx: Tx, e: { date: string /*YYYY-MM-DD*/, memo: string, source: { type: string, id: string, ref?: string },
  lines: { account: string /*ledger account code*/, debit?: bigint, credit?: bigint, departmentId?: string|null, partyId?: string|null }[] }): Promise<{ entryId: string }>
reverse(tx: Tx, entryId: string, reason: string): Promise<{ entryId: string }>
moveMoney(tx, { accountId, amount: bigint, direction: 'in'|'out', ledgerCode: string, date, memo, source }) // updates account_balances FOR UPDATE + posts journal
```

Finish with `docs/progress/<phase>.md`: endpoints done vs catalog rows, cross-folder edits, gaps. Return a short summary.
