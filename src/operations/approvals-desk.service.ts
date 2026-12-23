import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, getTableColumns, gte, inArray, notInArray, or, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { approvalRules, approvalRuleVersions, approvals, approvalSteps, receipts, requisitions, users } from '../database/schema/index.js';
import { check, type Module } from '../domain/permissions.js';
import { rulesFor } from '../domain/rules.js';
import type { ApprovalRule, ApprovalSubject } from '../domain/operations.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { assertCan, toPermissionUser, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { isFinance } from './access.js';
import { approvalDetails } from './approval-details.js';
import { keyset, type PageQuery } from '../shared/pagination.js';
import type { ContextQuery, InboxQuery, PublishInput } from './operations.schemas.js';
import { RequisitionsRepository, toResponse } from './requisitions.repository.js';
import { RequisitionsService } from './requisitions.service.js';
import { BATCH_APPROVE_MAX, rwf } from './rules.js';

const RULE_EDITORS = ['system-admin', 'finance-manager', 'ceo'];
const view = ({ companyId: _c, ...a }: typeof approvals.$inferSelect) => a;

/** Inbox tabs, batch / quick approve, undo and the rule admin, on top of the shared engine. */
@Injectable()
export class ApprovalsDeskService {
  constructor(
    private readonly tx: TxService,
    private readonly engine: ApprovalsService,
    private readonly repo: RequisitionsRepository,
    private readonly requisitions: RequisitionsService,
    private readonly clock: Clock,
  ) {}

  /** Everything the user can decide now (role, limit, delegation), capped at 100. */
  async decidable() {
    return (await this.engine.inbox({ limit: 100 })).items;
  }

  async inbox(user: SessionUser, q: InboxQuery) {
    if (q.tab === 'decide') {
      const page = await this.engine.inbox(q);
      return this.tx.withTx(async (tx) => ({ ...page, items: await this.cards(tx, user, page.items.map(view)) }));
    }
    const decidedByMe = (decision?: string) =>
      sql`exists (select 1 from operations.approval_steps s where s.approval_id = ${approvals.id} and s.approver_id = ${user.userId}${decision ? sql` and s.decision = ${decision}` : sql``})`;
    const conditions: (SQL | undefined)[] = [q.type ? eq(approvals.subjectType, q.type) : undefined];
    if (q.tab === 'decided') conditions.push(decidedByMe());
    else if (q.tab === 'asked') {
      // Sent back with a question and not resubmitted yet.
      conditions.push(
        eq(approvals.status, 'changes-requested'),
        decidedByMe('changes-requested'),
        sql`not exists (select 1 from operations.approvals a2 where a2.subject_type = ${approvals.subjectType} and a2.subject_id = ${approvals.subjectId} and a2.status = 'pending')`,
      );
    } else {
      assertCan(user, 'approvals', 'view');
      conditions.push(eq(approvals.status, 'pending'), user.role === 'department-manager' ? eq(approvals.departmentId, user.departmentId as never) : undefined);
    }
    return this.tx.withTx(async (tx) => {
      const page = await this.page(tx, q, and(...conditions));
      return { ...page, items: await this.cards(tx, user, page.items.map(view)) };
    });
  }

  /** Approvals newest first unless sorted otherwise. */
  private async page(tx: Tx, q: PageQuery, where: SQL | undefined) {
    const k = keyset(q.sort, { createdAt: approvals.id, amount: approvals.amount, ref: approvals.subjectRef }, '-createdAt', approvals.id, q.cursor);
    const rows = await tx
      .select({ ...getTableColumns(approvals), cursorKey: k.key })
      .from(approvals)
      .where(and(where, k.after))
      .orderBy(...k.orderBy)
      .limit(q.limit + 1);
    return k.page(rows, q.limit);
  }

  /** Adds the per-type lines and whether the decider may also pay on this approval (final step, can move money). */
  private async cards<T extends { subjectType: ApprovalSubject; subjectId: string; finalStep?: boolean }>(tx: Tx, user: SessionUser, items: T[]) {
    const details = await approvalDetails(tx, items.filter((a) => a.subjectType !== 'requisition').map((a) => ({ type: a.subjectType, id: a.subjectId })));
    const may = (action: 'edit' | 'create') => check(toPermissionUser(user), 'transactions', action, { asOf: this.clock.today(), grants: user.permissions }).ok;
    const pays: Partial<Record<ApprovalSubject, boolean>> = { requisition: may('edit'), payout: may('create') };
    return items.map(({ finalStep, ...a }) => ({ ...a, detail: details.get(a.subjectId), canPayNow: !!finalStep && !!pays[a.subjectType] }));
  }

  /** My own requests for approval, with their ladders. */
  mine(user: SessionUser, q: PageQuery) {
    return this.tx.withTx(async (tx) => {
      const page = await this.page(tx, q, eq(approvals.requesterId, user.userId));
      const steps = page.items.length
        ? await tx.select().from(approvalSteps).where(inArray(approvalSteps.approvalId, page.items.map((r) => r.id))).orderBy(asc(approvalSteps.step))
        : [];
      return { ...page, items: page.items.map((a) => ({ ...view(a), steps: steps.filter((s) => s.approvalId === a.id).map(({ companyId: _c, ...s }) => s) })) };
    });
  }

  /** What's on my desk first, then everything else still open (read-only). */
  async decisionQueue(user: SessionUser) {
    assertCan(user, 'approvals', 'view');
    const mine = new Set((await this.decidable()).map((a) => a.id));
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select({ approval: approvals, approverRole: approvalSteps.approverRole, dueAt: approvalSteps.dueAt })
        .from(approvals)
        .innerJoin(approvalSteps, and(eq(approvalSteps.approvalId, approvals.id), eq(approvalSteps.step, approvals.currentStep)))
        .where(and(eq(approvals.status, 'pending'), user.role === 'department-manager' ? eq(approvals.departmentId, user.departmentId as never) : undefined))
        .orderBy(asc(approvalSteps.dueAt));
      const items = rows.map((r) => ({ ...view(r.approval), approverRole: r.approverRole, dueAt: r.dueAt, mine: mine.has(r.approval.id) }));
      return { items: items.sort((a, b) => Number(b.mine) - Number(a.mine)), mine: mine.size };
    });
  }

  /** Small items only; all or nothing. The engine checks the right to decide each one. */
  batch(ids: string[]) {
    const unique = [...new Set(ids)];
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(approvals).where(inArray(approvals.id, unique));
      if (rows.length !== unique.length) throw new AppError('not-found', 'Approval not found.');
      const big = rows.find((a) => a.amount > BATCH_APPROVE_MAX);
      if (big) throw new AppError('invalid', `${big.subjectRef} is above ${rwf(BATCH_APPROVE_MAX)}. Review it on its own.`);
      // In id order, so two overlapping batches can't deadlock.
      for (const id of [...unique].sort()) await this.engine.decide(id, 'approved');
      return { count: rows.length, total: rows.reduce((s, a) => s + a.amount, 0n), ids: unique };
    });
  }

  /** Swipe-to-approve: only when nothing needs a second look. */
  quickApprove(id: string) {
    return this.tx.withTx(async (tx) => {
      const [approval] = await tx.select().from(approvals).where(eq(approvals.id, id));
      if (!approval) throw new AppError('not-found', 'Approval not found.');
      // shortcut: only requisitions have server-side checks; other types need the full sheet.
      if (approval.subjectType !== 'requisition' || !(await this.clean(tx, approval.subjectId))) {
        throw new AppError('invalid', 'This one needs a closer look. Open it to approve.');
      }
      return this.engine.decide(id, 'approved');
    });
  }

  private async clean(tx: Tx, requisitionId: string) {
    const r = await this.repo.get(tx, { id: requisitionId });
    return (await this.requisitions.checks(tx, r)).every((c) => c.state === 'ok');
  }

  undo(id: string) {
    return this.engine.undo(id);
  }

  /**
   * One read per web screen: the approvals this user may see (with ladders), their records
   * and the reference data that screen names things with. Amounts go out as digit strings.
   * shortcut: decided history is the last 90 days (plus the record asked for); older rows are on the paged lists.
   */
  async context(user: SessionUser, { screen, id }: ContextQuery) {
    const decidable = await this.decidable();
    return this.tx.withTx(async (tx) => {
      const rows = async (q: SQL) => ((await tx.execute(q)) as unknown as { rows: Record<string, unknown>[] }).rows;
      const may = (m: Module) => check(toPermissionUser(user), m, 'view', { asOf: this.clock.today(), grants: user.permissions }).ok;
      const finance = isFinance(user);
      const since = new Date(this.clock.now().getTime() - 90 * 86_400_000);
      const mineStep = sql`exists (select 1 from operations.approval_steps s where s.approval_id = ${approvals.id} and s.approver_id = ${user.userId})`;
      const open = may('approvals')
        ? and(eq(approvals.status, 'pending'), user.role === 'department-manager' ? eq(approvals.departmentId, user.departmentId as never) : undefined)
        : undefined;
      const ids = decidable.map((a) => a.id);
      const all = finance || user.role === 'auditor' || RULE_EDITORS.includes(user.role);
      // `id` may name the record or one of its approval rounds.
      const asked = id ? sql`${approvals.subjectId} = coalesce((select x.subject_id from operations.approvals x where x.id = ${id}), ${id})` : undefined;
      const list = await tx
        .select()
        .from(approvals)
        .where(
          and(
            all ? undefined : or(eq(approvals.requesterId, user.userId), mineStep, open, ids.length ? inArray(approvals.id, ids) : undefined),
            or(eq(approvals.status, 'pending'), gte(approvals.createdAt, since), asked),
          ),
        )
        .orderBy(desc(approvals.id));
      const steps = list.length
        ? await tx.select().from(approvalSteps).where(inArray(approvalSteps.approvalId, list.map((a) => a.id))).orderBy(asc(approvalSteps.step))
        : [];
      const subjects = list.filter((a) => a.subjectType === 'requisition').map((a) => a.subjectId);
      if (id) subjects.push(id);
      const records = screen !== 'rules';
      const reqs = records
        ? await this.repo.list(
            tx,
            and(
              finance || user.role === 'auditor' ? undefined : or(eq(requisitions.requesterId, user.userId), subjects.length ? inArray(requisitions.id, subjects) : undefined),
              or(notInArray(requisitions.status, ['reconciled', 'cancelled', 'rejected']), gte(requisitions.createdAt, since), subjects.length ? inArray(requisitions.id, subjects) : undefined),
            ),
          )
        : [];
      const receiptRows = reqs.length ? await tx.select().from(receipts).where(inArray(receipts.requisitionId, reqs.map((r) => r.id))) : [];
      const quick: string[] = [];
      if (screen === 'inbox')
        for (const a of decidable) {
          if (a.subjectType !== 'requisition') continue;
          const r = reqs.find((x) => x.id === a.subjectId) ?? (await this.repo.get(tx, { id: a.subjectId }));
          if ((await this.requisitions.checks(tx, r)).every((c) => c.state === 'ok')) quick.push(a.id);
        }
      const details = records ? await approvalDetails(tx, list.filter((a) => a.subjectType !== 'requisition').map((a) => ({ type: a.subjectType, id: a.subjectId }))) : new Map();
      const money = screen === 'inbox' || screen === 'requisition';
      const places = records;
      const home = screen === 'home';
      const year = Number(this.clock.today().slice(0, 4));
      const realEstate = may('real-estate');
      // Names and roles are what every approval screen prints; the rest of the record is for user and rule admins.
      const people = may('users') || RULE_EDITORS.includes(user.role);
      // Without the budgets permission, only the caller's own department (the request form's budget line).
      const ownDept = may('budgets') ? undefined : (user.departmentId ?? '');
      // Otherwise only the people the payload names, plus who a request can be waiting on.
      const named = [...new Set([user.userId, ...list.map((a) => a.requesterId), ...steps.map((s) => s.approverId), ...reqs.map((r) => r.requesterId)].filter((id): id is string => !!id))];
      const delegationRows = await rows(sql`select id, from_id as "fromId", to_id as "toId", start::text as start, "end"::text as "end" from identity.delegations where to_id = ${user.userId} or from_id = ${user.userId}`);
      named.push(...delegationRows.flatMap((d) => [d.fromId as string, d.toId as string]));
      return {
        decidable: ids,
        quick,
        approvals: list.map((a) => ({ ...view(a), detail: details.get(a.subjectId), steps: steps.filter((s) => s.approvalId === a.id).map(({ companyId: _c, ...s }) => s) })),
        requisitions: reqs.map(toResponse),
        receipts: receiptRows.map(({ companyId: _c, ...x }) => x),
        rules: (home ? [] : await tx.select().from(approvalRules)).map((r) => ({ ...r, quotesAbove: r.quotesAbove === null ? null : Number(r.quotesAbove) })),
        users: await rows(
          people
            ? sql`select id, name, title, role, department_id as department, status, mfa, manager_id as "managerId", approval_limit::text as "approvalLimit" from identity.users`
            : sql`select id, name, role, department_id as department, status from identity.users where id in (${sql.join(named.map((id) => sql`${id}`), sql`, `)}) or role in ('finance-manager', 'ceo') or (role = 'department-manager' and department_id::text = ${user.departmentId ?? ''})`,
        ),
        delegations: delegationRows,
        accounts: finance && money
          ? await rows(sql`select a.id, a.slug, a.name, a.kind, a.institution, a.number_masked as "numberMasked", coalesce(b.balance, a.opening_balance)::text as balance from finance.accounts a left join finance.account_balances b on b.account_id = a.id where a.deleted_at is null order by a.name`)
          : [],
        budgets: !money ? [] : await rows(sql`select b.department_id as "departmentId", l.ledger_code as "ledgerCode", l.amount::text as amount from finance.budgets b join finance.budget_lines l on l.budget_id = b.id where b.fiscal_year = ${year}${ownDept === undefined ? sql`` : sql` and b.department_id::text = ${ownDept}`}`),
        spend: !money ? [] : await rows(sql`select department_id as "departmentId", ledger_code as "ledgerCode", sum(case when direction = 'out' then amount else -amount end)::text as amount from finance.transactions where status <> 'void' and date between ${`${year}-01-01`} and ${`${year}-12-31`}${ownDept === undefined ? sql`` : sql` and department_id::text = ${ownDept}`} group by 1, 2`),
        events: places && may('events') ? await rows(sql`select id, slug, name, venue, status, to_json(starts_at) #>> '{}' as "startsAt" from events.events order by starts_at desc`) : [],
        properties: places && realEstate ? await rows(sql`select id, slug, name from real_estate.properties order by name`) : [],
        units: home && realEstate ? await rows(sql`select id, property_id as "propertyId", label from real_estate.units where deleted_at is null`) : [],
        tenants: home && realEstate ? await rows(sql`select id, name from real_estate.tenants`) : [],
        suppliers: screen === 'requisition' && may('ecommerce') ? await rows(sql`select id, name, tin from ecommerce.suppliers order by name`) : [],
        loginEvents: home && may('users') ? await rows(sql`select id, to_json(at) #>> '{}' as at, success from identity.login_events where not success and at > now() - interval '7 days'`) : [],
      };
    });
  }

  flow(subject: ApprovalSubject) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(approvalRules);
      const rules = rows.map((r) => ({ ...r, quotesAbove: r.quotesAbove === null ? null : Number(r.quotesAbove) }) as unknown as ApprovalRule);
      const versions = await tx
        .select({ version: approvalRuleVersions, publishedBy: users.name })
        .from(approvalRuleVersions)
        .leftJoin(users, eq(users.id, approvalRuleVersions.publishedById))
        .where(eq(approvalRuleVersions.subject, subject))
        .orderBy(desc(approvalRuleVersions.ruleVersion));
      return {
        rules: rulesFor(rules, subject),
        versions: versions.map(({ version: { companyId: _c, ruleVersion, ...v }, publishedBy }) => ({ ...v, version: ruleVersion, publishedBy })),
        counts: rules.reduce<Partial<Record<ApprovalSubject, number>>>((acc, r) => ({ ...acc, [r.subject]: (acc[r.subject] ?? 0) + 1 }), {}),
      };
    });
  }

  /** New version of a flow's rules. Requests in progress keep their path. */
  publish(user: SessionUser, subject: ApprovalSubject, body: PublishInput) {
    if (!RULE_EDITORS.includes(user.role)) throw new AppError('forbidden', 'Only admins and the Finance manager can change approval rules.');
    return this.tx.withTx(async (tx) => {
      const { version } = await this.engine.publishRules(subject, body.rules, body.note, body.changes);
      const [{ inProgress }] = await tx
        .select({ inProgress: sql<number>`count(distinct ${approvals.subjectId})`.mapWith(Number) })
        .from(approvals)
        .where(and(eq(approvals.subjectType, subject), eq(approvals.status, 'pending')));
      return { version, inProgress };
    });
  }
}
