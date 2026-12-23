import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lt, notInArray, or, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { eventTasks } from '../database/schema/events.js';
import { users } from '../database/schema/identity.js';
import { maintenanceTickets } from '../database/schema/real-estate.js';
import { comments, documents } from '../database/schema/records.js';
import { workItems } from '../database/schema/work.js';
import { TxService } from '../database/tx.service.js';
import { DepartmentId } from '../domain/common.js';
import type { Module } from '../domain/permissions.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { decodeCursor, toPage } from '../shared/pagination.js';
import { CompanyContext } from '../shared/tenancy.js';
import { slaDue, transitionError, type WorkStatus } from './work.rules.js';
import type * as s from './work.schemas.js';

export type WorkItem = typeof workItems.$inferSelect;

/** The permission module behind each team. */
const MODULE_OF: Record<z.infer<typeof DepartmentId>, Module> = { 'real-estate': 'real-estate', events: 'events', ecommerce: 'ecommerce', finance: 'transactions', admin: 'settings' };

export function can(user: SessionUser, team: WorkItem['departmentId'], action: 'view' | 'edit' | 'create') {
  if (!team) return user.role === 'ceo';
  try {
    assertCan(user, MODULE_OF[team], action, { department: team });
    return true;
  } catch {
    return false;
  }
}

const isMine = (user: SessionUser, w: WorkItem) => w.assigneeUserId === user.userId || w.createdBy === user.userId;

/** Rows the user may see: their own, and their teams'. */
export function visible(user: SessionUser): SQL | undefined {
  if (user.role === 'ceo') return undefined;
  const teams = DepartmentId.options.filter((d) => can(user, d, 'view'));
  return or(eq(workItems.assigneeUserId, user.userId), eq(workItems.createdBy, user.userId), teams.length ? inArray(workItems.departmentId, teams) : undefined);
}

@Injectable()
export class WorkService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  list(user: SessionUser, q: z.output<typeof s.workQuery>) {
    const before = q.cursor ? decodeCursor(q.cursor, z.uuid()) : undefined;
    const w = workItems;
    return this.tx.withTx(async (tx) => {
      // shortcut: newest first; sort by due date needs a composite keyset.
      const rows = await tx
        .select()
        .from(w)
        .where(
          and(
            visible(user),
            q.mine ? eq(w.assigneeUserId, user.userId) : undefined,
            q.open ? notInArray(w.status, ['done', 'cancelled']) : undefined,
            q.type ? eq(w.type, q.type) : undefined,
            q.status ? eq(w.status, q.status) : undefined,
            q.team ? eq(w.departmentId, q.team) : undefined,
            q.assigneeUserId ? eq(w.assigneeUserId, q.assigneeUserId) : undefined,
            q.assigneePartyId ? eq(w.assigneePartyId, q.assigneePartyId) : undefined,
            q.entityType ? eq(w.entityType, q.entityType) : undefined,
            q.entityId ? eq(w.entityId, q.entityId) : undefined,
            before ? lt(w.id, before) : undefined,
          ),
        )
        .orderBy(desc(w.id))
        .limit(q.limit + 1);
      return toPage(rows, q.limit, (r) => r.id);
    });
  }

  private async load(tx: Tx, user: SessionUser, id: string, action: 'view' | 'edit') {
    const [w] = await tx.select().from(workItems).where(eq(workItems.id, id)).for('update');
    if (!w || (!isMine(user, w) && !can(user, w.departmentId, 'view'))) throw new AppError('not-found', 'Work item not found.');
    if (action === 'edit' && !isMine(user, w) && !can(user, w.departmentId, 'edit')) throw new AppError('forbidden', "You can't change this work item.");
    return w;
  }

  get(user: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const item = await this.load(tx, user, id, 'view');
      const notes = await tx
        .select({ id: comments.id, author: users.name, text: comments.text, createdAt: comments.createdAt })
        .from(comments)
        .innerJoin(users, eq(users.id, comments.authorId))
        .where(and(eq(comments.entityType, 'work-item'), eq(comments.entityId, id)))
        .orderBy(asc(comments.id));
      return { ...item, comments: notes };
    });
  }

  private async assertAssignee(tx: Tx, id: string | null | undefined) {
    if (!id) return;
    const [u] = await tx.select({ status: users.status }).from(users).where(eq(users.id, id));
    if (u?.status !== 'active') throw new AppError('invalid', 'Pick someone on the team.');
  }

  create(user: SessionUser, body: z.output<typeof s.createSchema>) {
    if (!can(user, body.departmentId, 'create')) throw new AppError('forbidden', "You can't create work for that team.");
    return this.tx.withTx(async (tx) => {
      await this.assertAssignee(tx, body.assigneeUserId);
      const [row] = await tx
        .insert(workItems)
        .values({
          ...body,
          companyId: CompanyContext.require().companyId,
          createdBy: user.userId,
          status: body.assigneeUserId || body.assigneePartyId ? 'assigned' : 'open',
          slaDueAt: slaDue(this.clock.now(), body.priority),
        })
        .returning();
      await this.record(row!, `Added ${row!.title}`, 'create');
      return row!;
    });
  }

  private record(w: WorkItem, summary: string, action: 'create' | 'update' = 'update') {
    return this.audit.record({ action, entity: 'work-item', entityId: w.id, entityRef: w.title, module: w.departmentId ?? 'admin', summary });
  }

  private async save(tx: Tx, w: WorkItem, ifMatch: number | undefined, set: Partial<typeof workItems.$inferInsert>) {
    if (ifMatch !== undefined && ifMatch !== w.version) throw new AppError('conflict', 'This work item changed meanwhile. Reload and try again.');
    const [row] = await tx.update(workItems).set({ ...set, version: w.version + 1 }).where(eq(workItems.id, w.id)).returning();
    return row!;
  }

  update(user: SessionUser, id: string, patch: z.output<typeof s.patchSchema>, ifMatch: number | undefined) {
    return this.tx.withTx(async (tx) => {
      const w = await this.load(tx, user, id, 'edit');
      const assigns = patch.assigneeUserId !== undefined || patch.assigneePartyId !== undefined;
      // The linked record owns these; change them there so the two can't drift apart.
      if (w.entityType && w.entityType !== 'support-ticket' && (assigns || patch.dueAt !== undefined || patch.priority)) throw new AppError('conflict', `Change this on the ${w.entityType} itself.`);
      if (assigns && !can(user, w.departmentId, 'edit')) throw new AppError('forbidden', "You can't reassign this.");
      await this.assertAssignee(tx, patch.assigneeUserId);
      if (patch.photos?.length) {
        const found = await tx.select({ id: documents.id }).from(documents).where(and(inArray(documents.id, patch.photos), isNull(documents.deletedAt)));
        if (found.length !== new Set(patch.photos).size) throw new AppError('invalid', 'One of the photos was not found.');
      }
      const assigned = !!(patch.assigneeUserId ?? (patch.assigneeUserId === null ? null : w.assigneeUserId)) || !!(patch.assigneePartyId ?? (patch.assigneePartyId === null ? null : w.assigneePartyId));
      const status: WorkStatus = assigns && w.status === 'open' && assigned ? 'assigned' : assigns && w.status === 'assigned' && !assigned ? 'open' : w.status;
      const row = await this.save(tx, w, ifMatch, { ...patch, status, ...(patch.priority && { slaDueAt: slaDue(w.createdAt, patch.priority) }) });
      await this.record(row, `Updated ${row.title}`);
      return row;
    });
  }

  move(user: SessionUser, id: string, to: WorkStatus, ifMatch: number | undefined) {
    return this.tx.withTx(async (tx) => {
      const w = await this.load(tx, user, id, 'edit');
      const refused = transitionError(w.status, to, !!(w.assigneeUserId || w.assigneePartyId));
      if (refused) throw new AppError('conflict', refused);
      await this.mirror(tx, w, to);
      const row = await this.save(tx, w, ifMatch, { status: to, completedAt: to === 'done' ? this.clock.now() : null });
      await this.record(row, `Moved ${row.title} to ${to}`);
      return row;
    });
  }

  /** Keeps the linked record in step. */
  private async mirror(tx: Tx, w: WorkItem, to: WorkStatus) {
    if (w.entityType === 'maintenance') {
      // Closing books the cost and may raise a bill, which only the ticket can do.
      if (to === 'done' || to === 'cancelled' || to === 'blocked' || w.status === 'done' || w.status === 'cancelled') throw new AppError('conflict', 'Do that on the maintenance ticket.');
      await tx.update(maintenanceTickets).set({ status: to }).where(eq(maintenanceTickets.id, w.entityId!));
    }
    if (w.entityType === 'event-task') {
      if (to === 'cancelled') throw new AppError('conflict', 'Remove the task on the event instead.');
      await tx.update(eventTasks).set({ doneAt: to === 'done' ? this.clock.now() : null }).where(eq(eventTasks.id, w.entityId!));
    }
  }

  comment(user: SessionUser, id: string, text: string) {
    return this.tx.withTx(async (tx) => {
      const w = await this.load(tx, user, id, 'view');
      const [row] = await tx
        .insert(comments)
        .values({ companyId: CompanyContext.require().companyId, createdBy: user.userId, authorId: user.userId, entityType: 'work-item', entityId: id, text })
        .returning({ id: comments.id, text: comments.text, createdAt: comments.createdAt });
      await this.record(w, `Commented on ${w.title}`);
      return row!;
    });
  }
}
