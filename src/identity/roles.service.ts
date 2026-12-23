import { checkVersion } from '../finance/finance.shared.js';
import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
import type { z } from 'zod';
import { roles, roleVersions } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { matrixChangeError, type RoleGrants } from '../domain/permissions.js';
import type { RoleSlug } from '../domain/people.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { toPermissionUser, type SessionUser } from '../shared/auth/session-user.js';
import { CacheBus } from '../shared/cache-bus.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { toPage } from '../shared/pagination.js';
import type { grantsSchema, PageQueryIn } from './identity.schemas.js';
import { after } from './users.service.js';

type RoleRow = typeof roles.$inferSelect;
const view = (r: RoleRow) => ({ id: r.slug, name: r.name, description: r.description, approvalLimit: r.approvalLimit, system: r.system, grants: r.grants as RoleGrants, version: r.version });

@Injectable()
export class RolesService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly bus: CacheBus,
  ) {}

  /** Runs the change, then drops cached principals (permissions and limits come from the role). */
  private async changed<T>(change: Promise<T>) {
    const result = await change;
    await this.bus.bust();
    return result;
  }

  async list() {
    const rows = await this.tx.withTx((tx) => tx.select().from(roles).orderBy(asc(roles.id)));
    return rows.map(view);
  }

  private async save(tx: Parameters<Parameters<TxService['withTx']>[0]>[0], me: SessionUser, role: RoleRow, change: { grants?: unknown; approvalLimit?: bigint | null }, note: string) {
    const [row] = await tx.update(roles).set({ ...change, version: role.version + 1 }).where(eq(roles.id, role.id)).returning();
    await tx.insert(roleVersions).values({ companyId: me.companyId, createdBy: me.userId, roleId: row.id, roleVersion: row.version, grants: row.grants, approvalLimit: row.approvalLimit, note });
    return row;
  }

  saveGrants(me: SessionUser, input: z.output<typeof grantsSchema>) {
    const next = input.grants as Partial<Record<RoleSlug, RoleGrants>>;
    const error = matrixChangeError(next, toPermissionUser(me), this.clock.today());
    if (error) throw new AppError('forbidden', error);
    return this.changed(this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(roles).for('update');
      const result: RoleRow[] = [];
      for (const role of rows) {
        checkVersion(role.version, input.versions?.[role.slug as RoleSlug]);
        const grants = next[role.slug as RoleSlug] ?? {};
        if (JSON.stringify(role.grants) === JSON.stringify(grants)) {
          result.push(role);
          continue;
        }
        result.push(await this.save(tx, me, role, { grants }, input.summary));
        await this.audit.record({ action: 'permission-change', entity: 'role', entityId: role.id, before: { grants: role.grants }, after: { grants }, reason: input.summary });
      }
      return result.map(view);
    }));
  }

  setLimit(me: SessionUser, slug: RoleSlug, limit: number | null, ifMatch?: number) {
    if (slug === 'ceo') throw new AppError('invalid', 'The CEO has no approval limit.');
    if (slug === me.role) throw new AppError('forbidden', "You can't change your own role's approval limit.");
    return this.changed(this.tx.withTx(async (tx) => {
      const [role] = await tx.select().from(roles).where(eq(roles.slug, slug)).for('update');
      if (!role) throw new AppError('not-found', 'Role not found.');
      checkVersion(role.version, ifMatch);
      const row = await this.save(tx, me, role, { approvalLimit: limit === null ? null : BigInt(limit) }, 'Approval limit');
      await this.audit.record({ action: 'permission-change', entity: 'role', entityId: role.id, before: { approvalLimit: role.approvalLimit }, after: { approvalLimit: row.approvalLimit } });
      return view(row);
    }));
  }

  async versions(slug: RoleSlug, query: PageQueryIn) {
    const before = after(query.cursor);
    const rows = await this.tx.withTx((tx) =>
      tx
        .select({ id: roleVersions.id, version: roleVersions.roleVersion, grants: roleVersions.grants, approvalLimit: roleVersions.approvalLimit, note: roleVersions.note, by: roleVersions.createdBy, at: roleVersions.createdAt })
        .from(roleVersions)
        .innerJoin(roles, eq(roles.id, roleVersions.roleId))
        .where(and(eq(roles.slug, slug), before ? lt(roleVersions.id, before) : undefined))
        .orderBy(desc(roleVersions.id))
        .limit(query.limit + 1),
    );
    return toPage(rows, query.limit, (v) => ({ id: v.id }));
  }
}
