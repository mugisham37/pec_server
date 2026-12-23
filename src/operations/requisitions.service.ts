import { assertNoPayoutInFlight } from '../payments/in-flight.js';
import type { DepartmentId } from '../domain/common.js';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, eq, getTableColumns, gte, ilike, inArray, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { events } from '../database/schema/events.js';
import { approvals, approvalSteps, requisitionItems, requisitions } from '../database/schema/operations.js';
import { users } from '../database/schema/identity.js';
import { properties } from '../database/schema/real-estate.js';
import { budgetLines, budgets, transactions } from '../database/schema/finance.js';
import { addDays, kigaliDate } from '../domain/dates.js';
import { matchRule, quotesRequired } from '../domain/rules.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { loadActor } from '../shared/approvals/actor.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { ApprovalHandlerRegistry, type ApprovalSubjectHandler } from '../shared/approvals/handlers.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { csv, keyset } from '../shared/pagination.js';
import { SearchService } from '../shared/search/search.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { z } from 'zod';
import { assertRequester, canView, homeDepartment, isFinance, viewScope } from './access.js';
import { RequisitionStatus } from '../domain/operations.js';
import { RECEIPTS_DUE } from './events.js';
import type { DraftPatch, ListQuery, PaymentInput } from './operations.schemas.js';
import { paidDate, RequisitionsRepository, toRequisition, toResponse, type Requisition } from './requisitions.repository.js';
import {
  filledItems, RECEIPTS_DUE_DAYS, reconcileView, reqStage, requisitionAge, requisitionErrors, requisitionTotal,
  requisitionTrack, rwf, shortRole,
} from './rules.js';

const EDITABLE = ['draft', 'changes-requested'];
const CANCELLABLE = ['draft', 'pending-approval', 'changes-requested'];
const href = (r: { ref: string }) => `/requisitions/${r.ref}`;

export type Check = { state: 'ok' | 'warn' | 'fail'; text: string };

/** Amount filter buckets of the list screen (upper bound exclusive). */
const AMOUNTS: Record<string, [number, number?]> = { lt500k: [0, 500_000], '500k-2m': [500_000, 2_000_000], '2m-5m': [2_000_000, 5_000_000], gte5m: [5_000_000] };

@Injectable()
export class RequisitionsService implements OnModuleInit, ApprovalSubjectHandler {
  readonly type = 'requisition' as const;

  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly repo: RequisitionsRepository,
    private readonly approvals: ApprovalsService,
    private readonly registry: ApprovalHandlerRegistry,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly outbox: OutboxService,
    private readonly numbering: NumberingService,
    private readonly search: SearchService,
  ) {}

  onModuleInit() {
    this.registry.register(this);
  }

  // ── Reads ───────────────────────────────────────────────────────────────
  list(user: SessionUser, q: ListQuery) {
    const visible = viewScope(user);
    if (visible === 'none') throw new AppError('forbidden', "You can't view requisitions.");
    const mine = eq(requisitions.requesterId, user.userId);
    const conditions: (SQL | undefined)[] = [
      q.scope === 'mine' || visible === 'own' ? mine : undefined,
      q.scope === 'department' ? eq(requisitions.departmentId, homeDepartment(user)) : undefined,
      visible === 'department' ? or(mine, eq(requisitions.departmentId, homeDepartment(user))) : undefined,
      or(ne(requisitions.status, 'draft'), mine),
      q.department ? eq(requisitions.departmentId, q.department) : undefined,
      q.from ? gte(requisitions.neededBy, q.from) : undefined,
      q.to ? lte(requisitions.neededBy, q.to) : undefined,
    ];
    const total = sql`(select coalesce(sum(i.qty * i.unit_price), 0) from ${requisitionItems} i where i.requisition_id = ${requisitions.id})`;
    const payee = sql<string>`${requisitions.payee} ->> 'name'`;
    const requester = sql<string>`(select u.name from ${users} u where u.id = ${requisitions.requesterId})`;
    const like = q.q ? `%${q.q}%` : undefined;
    return this.tx.withTx(async (tx) => {
      const people = await this.repo.approvers(tx);
      const stageIn = (stage: string) => inArray(requisitions.status, RequisitionStatus.options.filter((st) => reqStage(st) === stage));
      const buckets = csv(q.amount)?.flatMap((key) => (Object.hasOwn(AMOUNTS, key) ? [AMOUNTS[key]!] : []));
      const filters: (SQL | undefined)[] = [
        ...conditions,
        q.status ? eq(requisitions.status, q.status) : undefined,
        q.dept ? inArray(requisitions.departmentId, csv(q.dept) as DepartmentId[]) : undefined,
        q.category ? inArray(requisitions.category, csv(q.category)!) : undefined,
        buckets?.length ? or(...buckets.map(([min, max]) => (max ? sql`${total} >= ${min} and ${total} < ${max}` : sql`${total} >= ${min}`))) : undefined,
        q.with ? or(sql`false`, ...csv(q.with)!.map((id) => this.waitingOn(people, id))) : undefined,
        like ? or(ilike(requisitions.ref, like), ilike(requisitions.title, like), ilike(payee, like), ilike(requester, like)) : undefined,
      ];
      const where = and(...filters, q.stage ? stageIn(q.stage) : undefined);
      const k = keyset(q.sort, { ref: requisitions.ref, dept: requisitions.departmentId, requester, amount: total, status: requisitions.status, neededBy: requisitions.neededBy }, '-ref', requisitions.id, q.cursor);
      const rows = await tx
        .select({ ...getTableColumns(requisitions), cursorKey: k.key })
        .from(requisitions)
        .where(and(where, k.after))
        .orderBy(...k.orderBy)
        .limit(q.limit + 1);
      const items = await this.repo.items(tx, rows.map((r) => r.id));
      const page = k.page(rows, q.limit);
      const n = sql<number>`count(*)`.mapWith(Number);
      const view = { items: await this.rows(tx, user, page.items.map((r) => toRequisition(r, items.get(r.id)!))), nextCursor: page.nextCursor };
      // Counts, KPIs and filter choices with the first page only; later pages reuse them.
      if (q.cursor) return view;
      // Tab counts ignore the tab itself.
      const byStatus = await tx.select({ status: requisitions.status, n }).from(requisitions).where(and(...filters)).groupBy(requisitions.status);
      const counts: Record<string, number> = { all: 0 };
      for (const x of byStatus) {
        counts.all! += x.n;
        counts[reqStage(x.status)] = (counts[reqStage(x.status)] ?? 0) + x.n;
      }
      const [{ needsMe }] = await tx
        .select({ needsMe: n.as('needs_me') })
        .from(requisitions)
        .where(
          and(
            ...conditions,
            or(
              this.waitingOn(people, user.userId),
              isFinance(user) ? inArray(requisitions.status, ['approved', 'receipts-submitted']) : sql`false`,
              and(mine, inArray(requisitions.status, ['paid', 'changes-requested'])),
            ),
          ),
        );
      const scoped = await tx.selectDistinct({ requesterId: requisitions.requesterId }).from(requisitions).where(and(...conditions));
      const askers = await this.repo.names(tx, scoped.map((x) => x.requesterId));
      return {
        ...view,
        total: counts[q.stage ?? 'all'] ?? 0,
        counts,
        needsMe,
        /** Everyone a row can be waiting on, for the "With" filter. */
        holders: [...new Map([...people.map((p) => [p.id, p.name] as const), ...askers]).entries()].map(([id, name]) => ({ id, name })),
        kpis: await this.kpis(tx, and(...conditions)),
      };
    });
  }

  /** SQL mirror of the "with" column in `rows`. */
  private waitingOn(people: { id: string; role: string; departmentId: string | null }[], userId: string): SQL {
    if (!z.uuid().safeParse(userId).success) return sql`false`;
    const person = people.find((p) => p.id === userId);
    const role = person?.role;
    const pending = role
      ? and(
          eq(requisitions.status, 'pending-approval'),
          role === 'department-manager' ? eq(requisitions.departmentId, person.departmentId as DepartmentId) : undefined,
          sql`exists (select 1 from ${approvals} a join ${approvalSteps} s on s.approval_id = a.id and s.step = a.current_step where a.subject_type = 'requisition' and a.subject_id = ${requisitions.id} and a.status = 'pending' and s.approver_role = ${role})`,
        )
      : undefined;
    return or(
      pending,
      role === 'finance-manager' ? inArray(requisitions.status, ['approved', 'receipts-submitted']) : sql`false`,
      and(eq(requisitions.requesterId, userId), inArray(requisitions.status, ['paid', 'changes-requested', 'draft'])),
    )!;
  }

  /** List rows with requester, who it waits on, progress dots and the age chip. */
  async rows(tx: Tx, user: SessionUser, list: Requisition[]) {
    const rounds = await this.repo.steps(tx, list.map((r) => r.id));
    const people = await this.repo.approvers(tx);
    const names = await this.repo.names(tx, list.map((r) => r.requesterId));
    const holder = (role: string, department: string) => people.find((p) => p.role === role && (role !== 'department-manager' || p.departmentId === department));
    const today = this.clock.today();
    return list.map((r) => {
      const round = rounds.get(r.id);
      const paid = paidDate(r);
      let waiting: { userId?: string; name?: string; label: string } | undefined;
      const current = round?.status === 'pending' ? round.steps.find((s) => s.step === round.currentStep) : undefined;
      if (r.status === 'pending-approval' && current) {
        const p = holder(current.approverRole, r.departmentId);
        waiting = { userId: p?.id, name: p?.name, label: shortRole(current.approverRole) };
      } else if (r.status === 'approved' || r.status === 'receipts-submitted') {
        const p = holder('finance-manager', r.departmentId);
        waiting = { userId: p?.id, name: p?.name, label: 'Finance' };
      } else if (['paid', 'changes-requested', 'draft'].includes(r.status)) {
        waiting = { userId: r.requesterId, name: names.get(r.requesterId), label: 'Requester' };
      }
      return {
        requisition: toResponse(r),
        total: requisitionTotal(r.items),
        stage: reqStage(r.status),
        requester: { id: r.requesterId, name: names.get(r.requesterId) },
        with: waiting,
        track: requisitionTrack({ status: r.status, submittedAt: r.submittedAt, paidAt: r.payment?.paidAt, completedAt: r.reconcile?.completedAt }, round?.steps ?? [], names.get(r.requesterId)),
        age: requisitionAge(r.status, r.submittedAt ? kigaliDate(r.submittedAt) : undefined, paid, today),
        needsMe:
          waiting?.userId === user.userId ||
          (isFinance(user) && (r.status === 'approved' || r.status === 'receipts-submitted')) ||
          (r.requesterId === user.userId && (r.status === 'paid' || r.status === 'changes-requested')),
      };
    });
  }

  private async kpis(tx: Tx, where: SQL | undefined) {
    const overdueBefore = addDays(this.clock.today(), -RECEIPTS_DUE_DAYS);
    const rows = await tx
      .select({
        status: requisitions.status,
        paid: sql<boolean>`${requisitions.payment} is not null`,
        count: sql<number>`count(*)`.mapWith(Number),
        amount: sql<string>`coalesce(sum((select sum(i.qty * i.unit_price) from operations.requisition_items i where i.requisition_id = ${requisitions.id})), 0)`,
        overdue: sql<number>`count(*) filter (where (${requisitions.payment} ->> 'paidAt')::timestamptz::date < ${overdueBefore}::date)`.mapWith(Number),
      })
      .from(requisitions)
      .where(where)
      .groupBy(requisitions.status, sql`2`);
    const total = (f: (r: (typeof rows)[number]) => boolean) =>
      rows.filter(f).reduce((s, r) => ({ amount: s.amount + BigInt(r.amount), count: s.count + r.count }), { amount: 0n, count: 0 });
    return {
      requested: total((r) => r.status !== 'draft'),
      pending: total((r) => reqStage(r.status) === 'in-approval'),
      toPay: total((r) => r.status === 'approved'),
      paid: total((r) => r.paid),
      receiptsMissing: total((r) => r.status === 'paid'),
      overdue: rows.filter((r) => r.status === 'paid').reduce((s, r) => s + r.overdue, 0),
    };
  }

  get(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref });
      if (!canView(user, r, this.clock.today())) throw new AppError('forbidden', "You can't view this request.");
      const receipts = await this.repo.receipts(tx, r.id);
      const round = (await this.repo.steps(tx, [r.id])).get(r.id);
      const [row] = await this.rows(tx, user, [r]);
      const budget = await this.budget(tx, r);
      return {
        requisition: toResponse(r),
        row,
        total: requisitionTotal(r.items),
        approvals: round ? { id: round.approvalId, status: round.status, currentStep: round.currentStep, steps: round.steps.map(({ companyId: _c, ...s }) => s) } : null,
        receipts: receipts.map(({ companyId: _c, ...x }) => x),
        budget,
        checks: await this.checks(tx, r, budget),
        reconcile: reconcileView(r.items, receipts, r.reconcile, paidDate(r)),
        transactions: await tx
          .select({ id: transactions.id, ref: transactions.ref, date: transactions.date, amount: transactions.amount, direction: transactions.direction, status: transactions.status })
          .from(transactions)
          .where(and(eq(transactions.sourceType, 'requisition'), eq(transactions.sourceId, r.id))),
      };
    });
  }

  /**
   * Budget line (department x ledger code, this year). Cross-context read of finance tables:
   * spent = non-void transactions, committed = other requests approved or pending and not paid.
   */
  private async budget(tx: Tx, r: Requisition) {
    const year = Number(this.clock.today().slice(0, 4));
    const [line] = await tx
      .select({ amount: budgetLines.amount })
      .from(budgets)
      .innerJoin(budgetLines, eq(budgetLines.budgetId, budgets.id))
      .where(and(eq(budgets.departmentId, r.departmentId), eq(budgets.fiscalYear, year), eq(budgetLines.ledgerCode, r.category)));
    if (!line) return undefined;
    const [{ spent }] = await tx
      .select({ spent: sql<string>`coalesce(sum(case when ${transactions.direction} = 'out' then ${transactions.amount} else -${transactions.amount} end), 0)` })
      .from(transactions)
      .where(
        and(
          eq(transactions.departmentId, r.departmentId),
          eq(transactions.ledgerCode, r.category),
          ne(transactions.status, 'void'),
          gte(transactions.date, `${year}-01-01`),
          lte(transactions.date, `${year}-12-31`),
        ),
      );
    const [{ committed }] = await tx
      .select({ committed: sql<string>`coalesce(sum((select sum(i.qty * i.unit_price) from operations.requisition_items i where i.requisition_id = ${requisitions.id})), 0)` })
      .from(requisitions)
      .where(
        and(
          ne(requisitions.id, r.id),
          eq(requisitions.departmentId, r.departmentId),
          eq(requisitions.category, r.category),
          or(eq(requisitions.status, 'pending-approval'), eq(requisitions.status, 'approved')),
        ),
      );
    return { code: r.category, budget: line.amount, spent: BigInt(spent), committed: BigInt(committed), request: requisitionTotal(r.items) };
  }

  /** What an approver should look at; also gates quick-approve. */
  async checks(tx: Tx, r: Requisition, budget?: Awaited<ReturnType<RequisitionsService['budget']>>): Promise<Check[]> {
    budget ??= await this.budget(tx, r);
    const total = requisitionTotal(r.items);
    const checks: Check[] = [];
    if (!budget) checks.push({ state: 'warn', text: 'No budget line · Finance assigns one' });
    else {
      const pct = budget.budget > 0n ? Number(((budget.spent + budget.committed + total) * 100n) / budget.budget) : 101;
      if (pct >= 90) checks.push({ state: pct > 100 ? 'fail' : 'warn', text: `Budget ${pct}% used after this` });
      if (pct <= 100) checks.push({ state: 'ok', text: 'Within budget' });
    }
    const needed = quotesRequired(await this.repo.rules(tx), { subject: 'requisition', amount: Number(total), department: r.departmentId, category: r.category });
    const quotes = r.attachments.filter((f) => /quote/i.test(f.name)).length;
    if (needed) checks.push(quotes >= needed ? { state: 'ok', text: `${quotes} quotes attached` } : { state: 'warn', text: `Needs ${needed} quotes · ${quotes} attached` });
    checks.push(
      r.payee.tin && r.payee.accountMasked
        ? { state: 'ok', text: `Payee verified · ${r.payee.bank ?? 'Bank'} ${r.payee.accountMasked}` }
        : { state: 'warn', text: 'Payee not verified yet' },
    );
    const [duplicate] = await tx
      .select({ id: requisitions.id })
      .from(requisitions)
      .where(
        and(
          ne(requisitions.id, r.id),
          sql`${requisitions.payee} ->> 'name' = ${r.payee.name}`,
          sql`${requisitions.status} not in ('rejected', 'cancelled', 'draft')`,
          sql`(select sum(i.qty * i.unit_price) from operations.requisition_items i where i.requisition_id = ${requisitions.id}) = ${total}`,
        ),
      )
      .limit(1);
    checks.push(duplicate ? { state: 'warn', text: 'Same payee and amount on another request' } : { state: 'ok', text: 'No duplicate payment found' });
    return checks.sort((a, b) => Number(a.state === 'ok') - Number(b.state === 'ok'));
  }

  // ── Requester commands ──────────────────────────────────────────────────
  create(user: SessionUser, linked?: string) {
    const department = homeDepartment(user);
    assertCan(user, 'requisitions', 'create', { department });
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const link = linked ? await this.resolveLink(tx, linked) : undefined;
      const [row] = await tx
        .insert(requisitions)
        .values({
          id: uuidv7(),
          companyId,
          createdBy: user.userId,
          ref: await this.numbering.next(tx, companyId, 'requisition'),
          requesterId: user.userId,
          departmentId: department,
          title: '',
          purpose: '',
          category: link?.type === 'event' ? '5300' : link?.type === 'property' ? '5200' : '',
          payee: { name: '' },
          neededBy: addDays(this.clock.today(), 7),
          payMethod: 'bank',
          attachments: [],
          linkType: link?.type,
          linkId: link?.id,
        })
        .returning();
      await this.repo.replaceItems(tx, companyId, row.id, [{ description: '', qty: 1, unitPrice: 0n }]);
      await this.record('create', row, `Started ${row.ref}`);
      return toResponse(await this.repo.get(tx, { id: row.id }));
    });
  }

  /** `event:<slug|id>` or `property:<slug|id>`; an unknown one is ignored. Cross-context read. */
  private async resolveLink(tx: Tx, linked: string) {
    const [type, key] = linked.split(':') as ['event' | 'property', string];
    const table = type === 'event' ? events : properties;
    const isId = z.uuid().safeParse(key).success;
    const [row] = await tx.select({ id: table.id }).from(table).where(isId ? eq(table.id, key) : eq(table.slug, key));
    return row ? { type, id: row.id } : undefined;
  }

  /** Autosave: only the requester, only while it's a draft or sent back for changes. */
  save(user: SessionUser, ref: string, patch: DraftPatch, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref }, true);
      assertRequester(user, r, 'edit');
      if (!EDITABLE.includes(r.status)) throw new AppError('conflict', `${r.ref} was already submitted.`);
      const { items, link, ...fields } = patch;
      const row = await this.repo.update(tx, r.id, { ...fields, ...(link !== undefined && { linkType: link?.type ?? null, linkId: link?.id ?? null }) }, r.version, ifMatch);
      if (items) await this.repo.replaceItems(tx, r.companyId, r.id, items);
      await this.record('update', r, `Saved ${r.ref}`);
      return { savedAt: row.updatedAt, version: row.version };
    });
  }

  /** Validates, routes by the rules in force now, and asks the first approver. */
  /** A complete request raised by another module (maintenance ticket), inside its transaction. */
  async raise(
    tx: Tx,
    user: SessionUser,
    input: { title: string; purpose: string; departmentId: DepartmentId; category: string; payee: string; link: { type: 'event' | 'property' | 'maintenance'; id: string }; neededBy: string; description: string; amount: bigint },
  ) {
    const { companyId } = CompanyContext.require();
    const ref = await this.numbering.next(tx, companyId, 'requisition');
    const { link, payee, description, amount, ...fields } = input;
    const id = uuidv7();
    await tx.insert(requisitions).values({ ...fields, id, companyId, createdBy: user.userId, requesterId: user.userId, ref, payee: { name: payee }, linkType: link.type, linkId: link.id, status: 'pending-approval', submittedAt: this.clock.now() });
    await this.repo.replaceItems(tx, companyId, id, [{ description, qty: 1, unitPrice: amount }]);
    const { route } = await this.approvals.submit(tx, { subjectType: 'requisition', subjectId: id, subjectRef: ref, title: input.title, amount, departmentId: input.departmentId, requesterId: user.userId, category: input.category });
    if (!route.length) await tx.update(requisitions).set({ status: 'approved', approvedAmount: amount }).where(eq(requisitions.id, id));
    await this.audit.record({ action: 'create', entity: 'requisition', entityId: id, entityRef: ref, summary: `Requested approval: ${input.title}` });
    return { id, ref, route };
  }

  submit(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref }, true);
      assertRequester(user, r, 'submit');
      if (!EDITABLE.includes(r.status)) throw new AppError('conflict', `${r.ref} was already submitted.`);
      const items = filledItems(r.items);
      const amount = requisitionTotal(items);
      const actor = await loadActor(tx, user.userId);
      const input = { subject: 'requisition' as const, amount: Number(amount), department: r.departmentId, category: r.category, requesterRole: actor.role };
      const rules = await this.repo.rules(tx);
      const rule = matchRule(rules, input).rule;
      const errors = Object.entries(requisitionErrors({ ...r, items }, quotesRequired(rules, input), rule?.quotesAbove ?? null, this.clock.today()));
      if (errors.length) throw new AppError('invalid', errors[0][1], errors.map(([field, message]) => ({ field, message })));
      const { route } = await this.approvals.submit(tx, {
        subjectType: 'requisition',
        subjectId: r.id,
        subjectRef: r.ref,
        title: r.title,
        amount,
        departmentId: r.departmentId,
        requesterId: r.requesterId,
        category: r.category,
      });
      await this.repo.replaceItems(tx, r.companyId, r.id, items);
      const status = route.length ? 'pending-approval' : 'approved';
      await this.repo.update(
        tx,
        r.id,
        {
          status,
          submittedAt: this.clock.now(),
          route: rule ? { ruleId: rule.id, ruleName: rule.name, version: await this.repo.ruleVersion(tx) } : null,
          infoRequest: null,
          approvedAmount: route.length ? null : amount,
        },
        r.version,
      );
      await this.search.index(tx, { entityType: 'requisition', entityId: r.id, title: `${r.ref} ${r.title}`, body: r.purpose, href: href(r), module: 'requisitions', departmentId: r.departmentId });
      await this.record('update', r, `Submitted ${r.title} (${rwf(amount)}) · route ${route.join(' → ') || 'none'}`, { status: [r.status, status] });
      return { requisition: toResponse(await this.repo.get(tx, { id: r.id })), route };
    });
  }

  discard(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref }, true);
      if (r.requesterId !== user.userId || r.status !== 'draft') throw new AppError('forbidden', 'Only your own drafts can be discarded.');
      await tx.delete(requisitions).where(eq(requisitions.id, r.id));
      await this.record('delete', r, `Discarded draft ${r.ref}`);
    });
  }

  cancel(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref }, true);
      assertRequester(user, r, 'cancel');
      if (!CANCELLABLE.includes(r.status)) throw new AppError('conflict', 'This request is already approved. Ask Finance to stop the payment instead.');
      await this.approvals.cancel(tx, 'requisition', r.id);
      await this.repo.update(tx, r.id, { status: 'cancelled' }, r.version);
      await this.record('update', r, `Cancelled ${r.title}`, { status: [r.status, 'cancelled'] });
      return { ref: r.ref };
    });
  }

  // ── Finance / approver commands ─────────────────────────────────────────
  /** "Return / ask info": back to the requester; open steps are skipped. */
  sendBack(user: SessionUser, ref: string, message: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref }, true);
      const round = (await this.repo.steps(tx, [r.id])).get(r.id);
      const current = round?.status === 'pending' ? round.steps.find((s) => s.step === round.currentStep) : undefined;
      const myStep = current?.approverRole === user.role && r.requesterId !== user.userId && (user.role !== 'department-manager' || user.departmentId === r.departmentId);
      if (!isFinance(user) && !myStep) throw new AppError('forbidden', 'Only Finance or the current approver can send this back.');
      if (r.status !== 'pending-approval' && r.status !== 'approved') throw new AppError('conflict', `${r.ref} can't be sent back now.`);
      await this.approvals.cancel(tx, 'requisition', r.id);
      await this.repo.update(tx, r.id, { status: 'changes-requested', approvedAmount: null, infoRequest: { message, byId: user.userId, at: this.clock.now().toISOString() } }, r.version);
      await this.tell(tx, r.requesterId, 'approval', `${r.ref} needs more info`, message, `${href(r)}/edit`);
      await this.record('update', r, `Returned to requester: ${message}`, { status: [r.status, 'changes-requested'] });
      return { ref: r.ref };
    });
  }

  /** Money out of the chosen account through the ledger; receipts are due in 7 days. */
  pay(user: SessionUser, ref: string, p: PaymentInput) {
    assertCan(user, 'transactions', 'edit');
    const today = this.clock.today();
    if (p.date > today) throw new AppError('invalid', "Payment date can't be in the future.");
    // A made-up reference is not proof of payment: "pay now" goes through a payout intent.
    if (/^PAYNOW-/i.test(p.reference)) throw new AppError('invalid', 'Use Pay now, or enter the real bank or MoMo reference.');
    return this.tx.withTx(async (tx) => {
      const r = await this.repo.get(tx, { ref }, true);
      if (r.status !== 'approved') throw new AppError('conflict', `${r.ref} must be approved before it's paid.`);
      if (r.requesterId === user.userId) throw new AppError('forbidden', "You can't pay your own request.");
      await assertNoPayoutInFlight(tx, r.id);
      const amount = r.approvedAmount ?? requisitionTotal(r.items);
      const moved = await this.ledger.moveMoney(tx, {
        accountId: p.accountId,
        amount,
        direction: 'out',
        ledgerCode: r.category,
        date: p.date,
        memo: `${r.ref} – ${r.title}`,
        source: { type: 'requisition', id: r.id, ref: r.ref },
        departmentId: r.departmentId,
        counterparty: r.payee.name,
        reference: p.reference,
        method: p.method,
      });
      const paidAt = p.date === today ? this.clock.now().toISOString() : `${p.date}T12:00:00.000Z`;
      await this.repo.update(
        tx,
        r.id,
        { status: 'paid', payment: { accountId: p.accountId, method: p.method, paidAt, reference: p.reference, transactionId: moved.transactionId, entryId: moved.entryId } },
        r.version,
      );
      const due = addDays(p.date, RECEIPTS_DUE_DAYS);
      await this.tell(tx, r.requesterId, 'payment', `${r.ref} paid · upload receipts`, `${rwf(amount)} paid to ${r.payee.name}. Upload receipts by ${due}.`, `${href(r)}/receipts`);
      await this.outbox.enqueue(tx, { type: RECEIPTS_DUE, payload: { requisitionId: r.id, attempt: 1 }, availableAt: new Date(`${due}T09:00:00+02:00`) });
      await this.record('pay', r, `Paid ${rwf(amount)} to ${r.payee.name} (${p.reference})`, { status: ['approved', 'paid'] });
      return { requisition: toResponse(await this.repo.get(tx, { id: r.id })), amount };
    });
  }

  // ── Approval subject handler ────────────────────────────────────────────
  async onApproved(tx: Tx, id: string) {
    const r = await this.repo.get(tx, { id }, true);
    this.assertPending(r);
    await this.repo.update(tx, id, { status: 'approved', approvedAmount: requisitionTotal(r.items) }, r.version);
  }

  async onRejected(tx: Tx, id: string) {
    const r = await this.repo.get(tx, { id }, true);
    this.assertPending(r);
    await this.repo.update(tx, id, { status: 'rejected' }, r.version);
  }

  async onChangesRequested(tx: Tx, id: string, by: string, message: string) {
    const r = await this.repo.get(tx, { id }, true);
    this.assertPending(r);
    await this.repo.update(tx, id, { status: 'changes-requested', infoRequest: { message, byId: by, at: this.clock.now().toISOString() } }, r.version);
  }

  async onUndone(tx: Tx, id: string) {
    const r = await this.repo.get(tx, { id }, true);
    if (!['approved', 'rejected', 'changes-requested'].includes(r.status)) throw new AppError('conflict', `${r.ref} has already moved on.`);
    await this.repo.update(tx, id, { status: 'pending-approval', approvedAmount: null, infoRequest: null }, r.version);
  }

  private assertPending(r: Requisition) {
    if (r.status !== 'pending-approval') throw new AppError('conflict', `${r.ref} is not waiting for approval.`);
  }

  private tell(tx: Tx, userId: string, type: 'approval' | 'payment' | 'reminder', title: string, body: string, to: string) {
    return this.notify.notify(tx, { userIds: [userId], type, module: 'operations', title, body, href: to });
  }

  private record(action: 'create' | 'update' | 'delete' | 'pay', r: { id: string; ref: string }, summary: string, diff?: Record<string, [unknown, unknown]>) {
    return this.audit.record({ action, entity: 'requisition', entityId: r.id, entityRef: r.ref, summary, diff });
  }
}
