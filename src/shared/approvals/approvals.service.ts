import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt, inArray, lt, ne, or, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { approvalRules, approvalRuleVersions, approvals, approvalSteps, delegations, roles, users } from '../../database/schema/index.js';
import { checkOnBehalf, lowerLimit } from '../../domain/delegation.js';
import type { DepartmentId } from '../../domain/common.js';
import type { ApprovalRule, ApprovalSubject } from '../../domain/operations.js';
import type { Notification, RoleSlug } from '../../domain/people.js';
import { check } from '../../domain/permissions.js';
import { matchRule } from '../../domain/rules.js';
import { AuditService } from '../audit/audit.service.js';
import { Clock } from '../clock.js';
import { AppError } from '../errors.js';
import { NotifyService } from '../notify/notify.service.js';
import { keyset, type PageQuery } from '../pagination.js';
import { CompanyContext } from '../tenancy.js';
import { currentUserId, loadActor, type Actor } from './actor.js';
import { ApprovalHandlerRegistry } from './handlers.js';
import { approvalRoute, ruleProblems, type RoleLimits } from './routing.js';

export type SubmitInput = {
  subjectType: ApprovalSubject;
  subjectId: string;
  subjectRef: string;
  title: string;
  amount: bigint;
  departmentId: DepartmentId;
  requesterId: string;
  category?: string;
};
export type Decision = 'approved' | 'rejected' | 'changes-requested';
type Approval = typeof approvals.$inferSelect;

const DEFAULT_ESCALATE_HOURS = 48;
const UNDO_MS = 15_000;
const moduleOf = (d: string): Notification['module'] => (['real-estate', 'events', 'ecommerce'].includes(d) ? (d as Notification['module']) : 'operations');

/** The generic approval engine (S36/S37/S58): rules, steps, limits, separation of duties, delegation. */
@Injectable()
export class ApprovalsService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly registry: ApprovalHandlerRegistry,
  ) {}

  /**
   * Starts (or restarts) the approval of one record inside the caller's transaction.
   * An empty `route` means no approval is needed: the caller applies the change itself.
   */
  async submit(tx: Tx, input: SubmitInput): Promise<{ approvalId: string | null; route: RoleSlug[] }> {
    const { companyId, userId } = CompanyContext.require();
    const requester = await loadActor(tx, input.requesterId);
    const rules = await this.rules(tx, input.subjectType);
    const routeInput = {
      subject: input.subjectType,
      amount: Number(input.amount),
      department: input.departmentId,
      category: input.category,
      requesterRole: requester.role,
    };
    const route = approvalRoute(routeInput, rules, await this.limits(tx));
    await this.cancel(tx, input.subjectType, input.subjectId);
    if (!route.length) return { approvalId: null, route };

    const hours = matchRule(rules, routeInput).rule?.escalateHours ?? DEFAULT_ESCALATE_HOURS;
    const { category: _category, ...fields } = input;
    const [approval] = await tx.insert(approvals).values({ ...fields, companyId, createdBy: userId }).returning();
    await tx.insert(approvalSteps).values(
      route.map((approverRole, i) => ({ companyId, approvalId: approval.id, step: i + 1, approverRole, dueAt: this.dueAt(hours * (i + 1)) })),
    );
    await this.askApprovers(tx, approval, route[0]);
    return { approvalId: approval.id, route };
  }

  /** The route `submit` would take, without creating anything. */
  async preview(tx: Tx, input: Pick<SubmitInput, 'subjectType' | 'amount' | 'departmentId' | 'requesterId'>): Promise<RoleSlug[]> {
    const requester = await loadActor(tx, input.requesterId);
    return approvalRoute({ subject: input.subjectType, amount: Number(input.amount), department: input.departmentId, requesterRole: requester.role }, await this.rules(tx, input.subjectType), await this.limits(tx));
  }

  /** The requester withdrew, or is resubmitting: open steps are skipped. */
  async cancel(tx: Tx, subjectType: ApprovalSubject, subjectId: string) {
    const closed = await tx
      .update(approvals)
      .set({ status: 'skipped' })
      .where(and(eq(approvals.subjectType, subjectType), eq(approvals.subjectId, subjectId), eq(approvals.status, 'pending')))
      .returning({ id: approvals.id });
    if (!closed.length) return;
    await tx
      .update(approvalSteps)
      .set({ decision: 'skipped' })
      .where(and(inArray(approvalSteps.approvalId, closed.map((a) => a.id)), eq(approvalSteps.decision, 'pending')));
  }

  /** Decides the current step as the signed-in user; the last approval applies the subject. */
  decide(approvalId: string, decision: Decision, comment?: string) {
    const userId = currentUserId();
    const reason = comment?.trim();
    if (decision !== 'approved' && !reason) throw new AppError('invalid', decision === 'rejected' ? 'Add a note to reject.' : 'Add a note to say what info you need.');

    return this.tx.withTx(async (tx) => {
      const [approval] = await tx.select().from(approvals).where(eq(approvals.id, approvalId)).for('update');
      if (!approval) throw new AppError('not-found', 'Approval not found.');
      const steps = await tx.select().from(approvalSteps).where(eq(approvalSteps.approvalId, approvalId)).orderBy(asc(approvalSteps.step));
      const step = steps.find((s) => s.step === approval.currentStep);
      if (approval.status !== 'pending' || step?.decision !== 'pending') throw new AppError('conflict', 'This was already decided.');
      const last = step.step === steps.at(-1)!.step;

      // Separation of duties: not the requester, not the submitter, not twice on one path.
      if (approval.requesterId === userId || approval.createdBy === userId) throw new AppError('forbidden', "You can't approve your own request.");
      if (steps.some((s) => s.approverId === userId)) throw new AppError('forbidden', 'You already decided an earlier step.');

      const me = await loadActor(tx, userId);
      const onBehalfOf = await this.authorize(tx, me, approval, step.approverRole, last);

      await tx
        .update(approvalSteps)
        .set({ decision, approverId: userId, delegateOfId: onBehalfOf?.id ?? null, comment: reason ?? null, decidedAt: this.clock.now() })
        .where(eq(approvalSteps.id, step.id));
      const final = decision !== 'approved' || last;
      await tx
        .update(approvals)
        .set(final ? { status: decision } : { currentStep: step.step + 1 })
        .where(eq(approvals.id, approvalId));
      if (final) {
        await tx
          .update(approvalSteps)
          .set({ decision: 'skipped' })
          .where(and(eq(approvalSteps.approvalId, approvalId), gt(approvalSteps.step, step.step)));
        const handler = this.registry.get(approval.subjectType);
        if (decision === 'approved') await handler.onApproved(tx, approval.subjectId, userId);
        else if (decision === 'changes-requested' && handler.onChangesRequested) await handler.onChangesRequested(tx, approval.subjectId, userId, reason!);
        else await handler.onRejected(tx, approval.subjectId, userId, reason!);
      }

      await this.audit.record({
        action: decision === 'approved' ? 'approve' : decision === 'rejected' ? 'reject' : 'update',
        entity: approval.subjectType,
        entityId: approval.subjectId,
        entityRef: approval.subjectRef,
        summary: `${decision === 'approved' ? 'Approved' : decision === 'rejected' ? 'Rejected' : 'Asked for info on'} ${approval.title}${reason ? `: ${reason}` : ''}`,
        diff: { decision: ['pending', decision] },
        ...(onBehalfOf && { onBehalfOfId: onBehalfOf.id, reason: `On behalf of ${onBehalfOf.name} (out of office)` }),
      });

      const nextRole = final ? undefined : steps.find((s) => s.step === step.step + 1)!.approverRole;
      if (nextRole) await this.askApprovers(tx, approval, nextRole);
      else {
        await this.notify.notify(tx, {
          userIds: [approval.requesterId],
          type: 'approval',
          module: moduleOf(approval.departmentId),
          title: decision === 'changes-requested' ? `${me.name} asked about ${approval.subjectRef}` : `${approval.subjectRef} ${decision}`,
          body: reason ?? approval.title,
          href: `/approvals/${approval.subjectType}/${approval.subjectRef}`,
        });
      }
      return { id: approvalId, status: final ? decision : ('pending' as const), nextRole };
    });
  }

  /** Reverses the signed-in user's latest decision within 15 s, while nobody has acted after it. */
  undo(approvalId: string) {
    const userId = currentUserId();
    return this.tx.withTx(async (tx) => {
      const [approval] = await tx.select().from(approvals).where(eq(approvals.id, approvalId)).for('update');
      if (!approval) throw new AppError('not-found', 'Approval not found.');
      const steps = await tx.select().from(approvalSteps).where(eq(approvalSteps.approvalId, approvalId)).orderBy(asc(approvalSteps.step));
      const step = steps.filter((s) => s.decidedAt).at(-1);
      if (!step || step.approverId !== userId || this.clock.now().getTime() - step.decidedAt!.getTime() > UNDO_MS) {
        throw new AppError('conflict', 'Too late to undo. Ask the requester to resubmit.');
      }
      if (approval.status !== 'pending') {
        const handler = this.registry.get(approval.subjectType);
        if (!handler.onUndone) throw new AppError('conflict', "This decision can't be undone.");
        await handler.onUndone(tx, approval.subjectId);
      }
      await tx.update(approvalSteps).set({ decision: 'pending', approverId: null, delegateOfId: null, comment: null, decidedAt: null }).where(eq(approvalSteps.id, step.id));
      await tx.update(approvalSteps).set({ decision: 'pending' }).where(and(eq(approvalSteps.approvalId, approvalId), gt(approvalSteps.step, step.step)));
      await tx.update(approvals).set({ status: 'pending', currentStep: step.step }).where(eq(approvals.id, approvalId));
      await this.audit.record({ action: 'update', entity: approval.subjectType, entityId: approval.subjectId, entityRef: approval.subjectRef, summary: `Undid a decision on ${approval.title}` });
      return { id: approvalId };
    });
  }

  /** What the signed-in user can decide now, own role or standing in for someone, oldest first. */
  inbox(query: PageQuery & { type?: ApprovalSubject }) {
    const userId = currentUserId();
    return this.tx.withTx(async (tx) => {
      const me = await loadActor(tx, userId);
      const asOf = this.clock.today();
      const lastStep = sql`${approvalSteps.step} = (select max(s.step) from operations.approval_steps s where s.approval_id = ${approvals.id})`;
      const canApprove = check(me, 'approvals', 'approve', { asOf, grants: me.grants }).ok;
      const identities: { actor: Actor; limit: number | undefined }[] = [
        ...(canApprove ? [{ actor: me, limit: me.approvalLimit }] : []),
        ...(await this.absentees(tx, userId))
          .filter((a) => a.role !== me.role)
          .map((actor) => ({ actor, limit: lowerLimit(actor.approvalLimit, me.approvalLimit ?? 0) ?? undefined })),
      ];
      const mine: (SQL | undefined)[] = identities
        .filter((i) => i.limit)
        .map(({ actor, limit }) =>
          and(
            eq(approvalSteps.approverRole, actor.role),
            ne(approvals.requesterId, actor.id),
            actor.role === 'department-manager' ? eq(approvals.departmentId, actor.department!) : undefined,
            or(
              sql`not ${lastStep}`,
              sql`${approvals.amount} <= ${limit}`,
              actor.role === 'finance-manager' ? sql`exists (select 1 from identity.users u where u.id = ${approvals.requesterId} and u.role = 'ceo')` : undefined,
            ),
          ),
        );
      if (!mine.length) return { items: [], nextCursor: null };

      // ids are UUIDv7, so id order is creation order and needs no timestamp precision games
      const k = keyset(query.sort, { createdAt: approvals.id, amount: approvals.amount, ref: approvals.subjectRef }, 'createdAt', approvals.id, query.cursor);
      const rows = await tx
        .select({ approval: approvals, step: approvalSteps, finalStep: sql<boolean>`${lastStep}`, cursorKey: k.key })
        .from(approvals)
        .innerJoin(approvalSteps, and(eq(approvalSteps.approvalId, approvals.id), eq(approvalSteps.step, approvals.currentStep)))
        .where(
          and(
            eq(approvals.status, 'pending'),
            ne(approvals.requesterId, userId),
            or(...mine),
            query.type ? eq(approvals.subjectType, query.type) : undefined,
            k.after,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(query.limit + 1);
      const items = rows.map(({ approval, step, finalStep, cursorKey }) => ({ ...approval, approverRole: step.approverRole, dueAt: step.dueAt, finalStep, cursorKey }));
      return k.page(items, query.limit);
    });
  }

  /** Publishes a flow's rules as a new version. Requests in progress keep their path. The caller checks the role. */
  publishRules(subject: ApprovalSubject, rules: ApprovalRule[], note: string, changes: string[]) {
    const { companyId } = CompanyContext.require();
    const userId = currentUserId();
    const [problem] = ruleProblems(rules);
    if (problem) throw new AppError('invalid', problem);
    if (note.trim().length < 5) throw new AppError('invalid', 'Add a short change note.');
    const ordered = rules.map((r, i) => ({ ...r, subject, order: r.fallback ? 99 : i }));
    return this.tx.withTx(async (tx) => {
      const [{ version }] = await tx
        .select({ version: sql<number>`coalesce(max(${approvalRuleVersions.ruleVersion}), 0) + 1`.mapWith(Number) })
        .from(approvalRuleVersions)
        .where(eq(approvalRuleVersions.subject, subject));
      await tx.delete(approvalRules).where(eq(approvalRules.subject, subject));
      await tx.insert(approvalRules).values(
        ordered.map(({ id: _id, quotesAbove, ...r }) => ({ ...r, companyId, createdBy: userId, quotesAbove: quotesAbove === null ? null : BigInt(quotesAbove) })),
      );
      // A concurrent publish collides on the unique version and becomes a 409.
      await tx.insert(approvalRuleVersions).values({ companyId, subject, ruleVersion: version, publishedAt: this.clock.now(), publishedById: userId, note: note.trim(), changes, rules: ordered });
      await this.audit.record({
        action: 'update',
        entity: 'approval-rules',
        entityId: subject,
        entityRef: `${subject} rules v${version}`,
        summary: `Published ${subject} approval rules v${version}: ${note.trim()}`,
      });
      return { version };
    });
  }

  /** Escalation hook for the scheduled job (A12): overdue steps move to the rule's `escalateTo`. Run per company. */
  escalateOverdue() {
    return this.tx.withTx(async (tx) => {
      const overdue = await tx
        .select({ approval: approvals, step: approvalSteps })
        .from(approvals)
        .innerJoin(approvalSteps, and(eq(approvalSteps.approvalId, approvals.id), eq(approvalSteps.step, approvals.currentStep)))
        .where(and(eq(approvals.status, 'pending'), lt(approvalSteps.dueAt, this.clock.now())))
        .for('update', { skipLocked: true });
      let count = 0;
      for (const { approval, step } of overdue) {
        const requester = await loadActor(tx, approval.requesterId);
        const rule = matchRule(await this.rules(tx, approval.subjectType), {
          subject: approval.subjectType,
          amount: Number(approval.amount),
          department: approval.departmentId,
          requesterRole: requester.role,
        }).rule;
        if (!rule || rule.escalateTo === step.approverRole || rule.escalateTo === requester.role) continue;
        await tx.update(approvalSteps).set({ approverRole: rule.escalateTo, dueAt: this.dueAt(rule.escalateHours) }).where(eq(approvalSteps.id, step.id));
        await this.audit.record({
          action: 'update',
          entity: approval.subjectType,
          entityId: approval.subjectId,
          entityRef: approval.subjectRef,
          summary: `Escalated ${approval.title} to ${rule.escalateTo}`,
          diff: { approverRole: [step.approverRole, rule.escalateTo] },
        });
        await this.askApprovers(tx, approval, rule.escalateTo);
        count++;
      }
      return count;
    });
  }

  /** Scheduled job: nudges the approvers of steps due within a day (or already late). Run per company. */
  remindDue() {
    return this.tx.withTx(async (tx) => {
      const due = await tx
        .select({ approval: approvals, step: approvalSteps })
        .from(approvals)
        .innerJoin(approvalSteps, and(eq(approvalSteps.approvalId, approvals.id), eq(approvalSteps.step, approvals.currentStep)))
        .where(and(eq(approvals.status, 'pending'), lt(approvalSteps.dueAt, this.dueAt(24))));
      for (const { approval, step } of due) await this.askApprovers(tx, approval, step.approverRole);
      return due.length;
    });
  }

  /** Returns whom the user stands in for, or nothing when acting in their own role; throws when not allowed. */
  private async authorize(tx: Tx, me: Actor, approval: Approval, role: RoleSlug, last: boolean): Promise<Actor | undefined> {
    const requester = await loadActor(tx, approval.requesterId);
    // Nobody approves themselves: the CEO's own request ends with the finance manager, whatever the amount.
    const waived = requester.role === 'ceo' && role === 'finance-manager';
    const ctx = {
      // An over-limit approver may endorse while a later (higher) step remains.
      amount: last && !waived ? Number(approval.amount) : undefined,
      department: approval.departmentId,
      requesterId: approval.requesterId,
      asOf: this.clock.today(),
    };
    if (me.role === role) {
      const result = check(me, 'approvals', 'approve', { ...ctx, grants: me.grants });
      if (result.ok) return undefined;
      throw new AppError('forbidden', result.reason === 'over-limit' ? 'This is above what you can approve.' : "You can't approve this.");
    }
    for (const absent of await this.absentees(tx, me.id)) {
      if (absent.role !== role) continue;
      const result = checkOnBehalf(absent, me, { ...ctx, amount: ctx.amount ?? 0, grants: absent.grants });
      // A stand-in with no approval limit of their own can't approve anything.
      if (result.ok && result.limit !== 0) return absent;
      throw new AppError('forbidden', `This is above what you can approve for ${absent.name}.`);
    }
    throw new AppError('forbidden', 'This step is waiting for someone else.');
  }

  /** Active users whose delegation to `userId` covers today. */
  private async absentees(tx: Tx, userId: string): Promise<Actor[]> {
    const today = this.clock.today();
    const rows = await tx
      .select({ fromId: delegations.fromId })
      .from(delegations)
      .where(and(eq(delegations.toId, userId), sql`${today}::date between ${delegations.start} and ${delegations.end}`));
    const actors = await Promise.all(rows.map((r) => loadActor(tx, r.fromId)));
    return actors.filter((a) => a.status === 'active');
  }

  private async askApprovers(tx: Tx, approval: Approval, role: RoleSlug) {
    const people = await tx
      .select({ id: users.id })
      .from(users)
      .where(
        and(
          eq(users.role, role),
          eq(users.status, 'active'),
          ne(users.id, approval.requesterId),
          role === 'department-manager' ? eq(users.departmentId, approval.departmentId) : undefined,
        ),
      );
    await this.notify.notify(tx, {
      userIds: people.map((p) => p.id),
      type: 'approval',
      module: moduleOf(approval.departmentId),
      title: `${approval.subjectRef} needs your approval`,
      body: approval.title,
      href: `/approvals/${approval.subjectType}/${approval.subjectRef}`,
    });
  }

  private async rules(tx: Tx, subject: ApprovalSubject): Promise<ApprovalRule[]> {
    const rows = await tx.select().from(approvalRules).where(eq(approvalRules.subject, subject));
    return rows.map((r) => ({ ...r, quotesAbove: r.quotesAbove === null ? null : Number(r.quotesAbove) }) as unknown as ApprovalRule);
  }

  private async limits(tx: Tx): Promise<RoleLimits> {
    const rows = await tx.select({ slug: roles.slug, limit: roles.approvalLimit }).from(roles);
    return Object.fromEntries(rows.map((r) => [r.slug, r.limit === null ? null : Number(r.limit)]));
  }

  private dueAt(hours: number): Date {
    return new Date(this.clock.now().getTime() + hours * 3_600_000);
  }
}
