import { Injectable } from '@nestjs/common';
import { and, desc, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { searchIndex } from '../../database/schema/index.js';
import { check, grantFor, MODULES, type Module } from '../../domain/permissions.js';
import { currentUserId, loadActor } from '../approvals/actor.js';
import { Clock } from '../clock.js';
import { CompanyContext } from '../tenancy.js';

export type SearchDocument = {
  entityType: string;
  entityId: string;
  title: string;
  body?: string;
  href: string;
  /** Who may find it: a permission module, and the department for department-bound roles. */
  module: Module;
  departmentId?: string | null;
};

/**
 * One index row per record, written in the same transaction as the record. (Direct upsert, not
 * via the outbox: atomic, and two updates of one record can't be applied out of order.)
 */
@Injectable()
export class SearchService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
  ) {}

  async index(tx: Tx, doc: SearchDocument) {
    const { companyId } = CompanyContext.require();
    const values = { ...doc, body: doc.body ?? '', departmentId: doc.departmentId ?? null, companyId };
    await tx
      .insert(searchIndex)
      .values(values)
      .onConflictDoUpdate({ target: [searchIndex.companyId, searchIndex.entityType, searchIndex.entityId], set: { ...values, updatedAt: new Date() } });
  }

  async remove(tx: Tx, entityType: string, entityId: string) {
    await tx.delete(searchIndex).where(and(eq(searchIndex.entityType, entityType), eq(searchIndex.entityId, entityId)));
  }

  /** Title by substring/trigram, body by full text, filtered to what the signed-in user may view. */
  search(q: string, limit: number) {
    return this.tx.withTx(async (tx) => {
      const me = await loadActor(tx, currentUserId());
      const asOf = this.clock.today();
      // shortcut: modules where the user only sees their own records are left out (the index has no owner).
      const visible = MODULES.filter((m) => {
        const grant = grantFor(me, m, me.grants);
        return check(me, m, 'view', { asOf, grants: me.grants }).ok && grant.level !== 'own' && grant.scope !== 'own';
      });
      if (!visible.length) return { items: [] };
      const departmentBound = visible.filter((m) => {
        const grant = grantFor(me, m, me.grants);
        return grant.level === 'department' || grant.scope === 'department';
      });
      const pattern = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      const items = await tx
        .select({ entityType: searchIndex.entityType, entityId: searchIndex.entityId, title: searchIndex.title, href: searchIndex.href, module: searchIndex.module })
        .from(searchIndex)
        .where(
          and(
            inArray(searchIndex.module, visible),
            departmentBound.length && me.department
              ? or(sql`${searchIndex.module} <> all(${sql.param(departmentBound)}::text[])`, isNull(searchIndex.departmentId), eq(searchIndex.departmentId, me.department))
              : undefined,
            or(
              ilike(searchIndex.title, pattern),
              sql`${searchIndex.title} % ${q}`,
              sql`to_tsvector('simple', ${searchIndex.body}) @@ plainto_tsquery('simple', ${q})`,
            ),
          ),
        )
        .orderBy(desc(sql`similarity(${searchIndex.title}, ${q})`))
        .limit(limit);
      return { items };
    });
  }
}
