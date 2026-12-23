import { Injectable } from '@nestjs/common';
import { and, asc, eq, gt } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { bills, comments, contracts, invoices, requisitions, users } from '../../database/schema/index.js';
import { auditModule } from '../../domain/audit.js';
import { check } from '../../domain/permissions.js';
import { currentUserId, loadActor } from '../approvals/actor.js';
import { Clock } from '../clock.js';
import { AppError } from '../errors.js';
import { decodeCursor, toPage, type PageQuery } from '../pagination.js';
import { CompanyContext } from '../tenancy.js';
import { AuditService } from './audit.service.js';

export type Target = { entityType: string; entityId: string };

/** Records whose module scope is narrower than the module: who owns them and which department. */
const SCOPED = {
  requisition: (tx: Tx, id: string) => tx.select({ department: requisitions.departmentId, ownerId: requisitions.requesterId }).from(requisitions).where(eq(requisitions.id, id)),
  contract: (tx: Tx, id: string) => tx.select({ department: contracts.departmentId, ownerId: contracts.ownerId }).from(contracts).where(eq(contracts.id, id)),
  bill: (tx: Tx, id: string) => tx.select({ department: bills.departmentId, ownerId: bills.createdBy }).from(bills).where(eq(bills.id, id)),
  invoice: (tx: Tx, id: string) => tx.select({ department: invoices.departmentId, ownerId: invoices.createdBy }).from(invoices).where(eq(invoices.id, id)),
};

/**
 * Comments on any record. Access = "may view that record": the module, plus department/owner for the
 * scoped ones above (operating modules are department-bound by the matrix already).
 */
@Injectable()
export class CommentsService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  list(target: Target, query: PageQuery) {
    return this.tx.withTx(async (tx) => {
      await this.assertCanView(tx, target);
      const after = query.cursor ? decodeCursor(query.cursor, z.uuid()) : undefined;
      const rows = await tx
        .select({ id: comments.id, authorId: comments.authorId, author: users.name, text: comments.text, createdAt: comments.createdAt })
        .from(comments)
        .innerJoin(users, eq(users.id, comments.authorId))
        .where(and(eq(comments.entityType, target.entityType), eq(comments.entityId, target.entityId), after ? gt(comments.id, after) : undefined))
        .orderBy(asc(comments.id))
        .limit(query.limit + 1);
      return toPage(rows, query.limit, (c) => c.id);
    });
  }

  add(target: Target, text: string) {
    const { companyId } = CompanyContext.require();
    const userId = currentUserId();
    return this.tx.withTx(async (tx) => {
      await this.assertCanView(tx, target);
      const [comment] = await tx
        .insert(comments)
        .values({ ...target, companyId, authorId: userId, createdBy: userId, text })
        .returning();
      await this.audit.record({ action: 'update', entity: target.entityType, entityId: target.entityId, summary: 'Commented', diff: { comment: [null, text] } });
      return comment;
    });
  }

  private async assertCanView(tx: Tx, { entityType, entityId }: Target) {
    const me = await loadActor(tx, currentUserId());
    const module = auditModule({ entity: { type: entityType, id: '' } });
    let record: { department: string; ownerId: string | null } | undefined;
    if (entityType in SCOPED) {
      [record] = await SCOPED[entityType as keyof typeof SCOPED](tx, entityId);
      if (!record) throw new AppError('not-found', 'Record not found.');
    }
    // Owners always see their own; finance works every money record (as in operations/access.ts).
    if (record && (record.ownerId === me.id || me.role === 'finance-manager' || me.role === 'accountant')) return;
    const scope = record && { department: record.department, ownerId: record.ownerId ?? undefined };
    if (!check(me, module, 'view', { asOf: this.clock.today(), grants: me.grants, ...scope }).ok) throw new AppError('forbidden', "You can't see this record.");
  }
}
