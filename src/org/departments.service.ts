import { Injectable } from '@nestjs/common';
import { and, eq, isNull, ne, notInArray } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { departments, requisitions, users } from '../database/schema/index.js';
import type { DepartmentId } from '../domain/common.js';
import type { RoleSlug } from '../domain/people.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { AppError } from '../shared/errors.js';
import { assertVersion } from './company.service.js';
import type { DepartmentInput } from './org.schemas.js';

/** Finance and admin roles carry no department on the user row; count them where they work. */
const homeOf = (u: { departmentId: DepartmentId | null; role: RoleSlug }) =>
  u.departmentId ?? (u.role === 'finance-manager' || u.role === 'accountant' ? 'finance' : u.role === 'system-admin' ? 'admin' : null);

const view = (d: typeof departments.$inferSelect) => ({ id: d.key, name: d.name, code: d.code, colour: d.colour, headId: d.headId, archived: d.archived, version: d.version });

@Injectable()
export class DepartmentsService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
  ) {}

  private async usage(tx: Tx) {
    const people = await tx
      .select({ departmentId: users.departmentId, role: users.role })
      .from(users)
      .where(and(ne(users.status, 'suspended'), isNull(users.revokedAt)));
    const open = await tx
      .select({ departmentId: requisitions.departmentId })
      .from(requisitions)
      .where(notInArray(requisitions.status, ['reconciled', 'rejected', 'cancelled']));
    return (key: DepartmentId) => ({
      people: people.filter((u) => homeOf(u) === key).length,
      openRequests: open.filter((r) => r.departmentId === key).length,
    });
  }

  list() {
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(departments).orderBy(departments.key);
      const usage = await this.usage(tx);
      return rows.map((d) => ({ ...view(d), ...usage(d.key) }));
    });
  }

  private async locked(tx: Tx, key: DepartmentId) {
    const all = await tx.select().from(departments).for('update');
    const found = all.find((d) => d.key === key);
    if (!found) throw new AppError('not-found', 'Department not found.');
    return { found, all };
  }

  save(key: DepartmentId, input: DepartmentInput, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const { found: before, all } = await this.locked(tx, key);
      assertVersion(before.version, ifMatch);
      const clash = all.find((d) => d.key !== key && (d.code === input.code || d.name.toLowerCase() === input.name.toLowerCase()));
      if (clash) throw new AppError('conflict', clash.code === input.code ? `Code ${input.code} is already used by ${clash.name}` : `${clash.name} already exists`);
      if (input.headId) {
        const [head] = await tx.select({ id: users.id }).from(users).where(and(eq(users.id, input.headId), eq(users.status, 'active')));
        if (!head) throw new AppError('invalid', 'Pick an active person as manager');
      }
      const next = { name: input.name, code: input.code, headId: input.headId ?? null, colour: input.colour ?? null };
      const changed = (['name', 'code', 'headId', 'colour'] as const).filter((k) => before[k] !== next[k]);
      if (!changed.length) return view(before);
      const [saved] = await tx
        .update(departments)
        .set({ ...next, version: before.version + 1 })
        .where(eq(departments.id, before.id))
        .returning();
      await this.audit.record({
        action: 'update',
        module: 'settings.company',
        risk: 'medium',
        entity: 'department',
        entityId: key,
        entityRef: input.name,
        summary: `Updated department ${input.name}`,
        diff: Object.fromEntries(changed.map((k) => [k, [before[k], next[k]]])),
      });
      return view(saved);
    });
  }

  setArchived(key: DepartmentId, archived: boolean) {
    return this.tx.withTx(async (tx) => {
      const { found: dep } = await this.locked(tx, key);
      if (dep.archived === archived) return view(dep);
      if (archived) {
        const u = (await this.usage(tx))(key);
        if (u.people || u.openRequests) {
          const what = [u.people && `${u.people} people`, u.openRequests && `${u.openRequests} open requests`].filter(Boolean).join(' and ');
          throw new AppError('conflict', `${dep.name} still has ${what}. Move or close them first.`);
        }
      }
      const [saved] = await tx
        .update(departments)
        .set({ archived, version: dep.version + 1 })
        .where(eq(departments.id, dep.id))
        .returning();
      await this.audit.record({
        action: 'update',
        module: 'settings.company',
        risk: 'medium',
        entity: 'department',
        entityId: key,
        entityRef: dep.name,
        summary: `${archived ? 'Archived' : 'Restored'} department ${dep.name}`,
        diff: { archived: [!archived, archived] },
      });
      return view(saved);
    });
  }
}
