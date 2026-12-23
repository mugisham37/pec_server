import { Injectable } from '@nestjs/common';
import { and, count, desc, eq, getTableColumns, ilike, inArray, isNull, lt, or, type SQL } from 'drizzle-orm';
import { loginEvents, roles, users } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import type { RoleGrants } from '../domain/permissions.js';
import type { RoleSlug } from '../domain/people.js';
import { CacheBus } from '../shared/cache-bus.js';
import { keyset } from '../shared/pagination.js';

export type UserRow = typeof users.$inferSelect;
export type UserFilter = { role?: string[]; department?: string[]; status?: string; q?: string; slug?: string; sort?: string; cursor?: string };

/** Every query runs in the session's company (RLS). */
@Injectable()
export class UsersRepository {
  constructor(
    private readonly tx: TxService,
    private readonly bus: CacheBus,
  ) {}

  list(filter: UserFilter, limit: number) {
    const k = keyset(filter.sort, { name: users.name, email: users.email, role: users.role, status: users.status, createdAt: users.createdAt }, 'createdAt', users.id, filter.cursor);
    const scope = this.scope(filter);
    return this.tx.withTx(async (tx) => {
      const where = and(scope, filter.status ? eq(users.status, filter.status as UserRow['status']) : undefined, k.after);
      const rows = await tx.select({ ...getTableColumns(users), cursorKey: k.key }).from(users).where(where).orderBy(...k.orderBy).limit(limit + 1);
      return k.page(rows, limit);
    });
  }

  /** Per status, under every filter but the status one (the list's tabs). */
  counts(filter: UserFilter) {
    return this.tx.withTx((tx) => tx.select({ status: users.status, count: count() }).from(users).where(this.scope(filter)).groupBy(users.status));
  }

  private scope({ role, department, q, slug }: UserFilter) {
    const where: (SQL | undefined)[] = [isNull(users.revokedAt)];
    if (role) where.push(inArray(users.role, role as UserRow['role'][]));
    if (department) {
      const named = department.filter((d) => d !== 'all') as NonNullable<UserRow['departmentId']>[];
      where.push(or(named.length ? inArray(users.departmentId, named) : undefined, department.includes('all') ? isNull(users.departmentId) : undefined));
    }
    if (slug) where.push(eq(users.slug, slug));
    if (q) {
      const like = `%${q.replace(/[\\%_]/g, '\\$&')}%`;
      where.push(or(ilike(users.name, like), ilike(users.email, like)));
    }
    return and(...where);
  }

  async find(id: string): Promise<UserRow | undefined> {
    const [row] = await this.tx.withTx((tx) => tx.select().from(users).where(eq(users.id, id)));
    return row;
  }

  async findByEmail(email: string): Promise<UserRow | undefined> {
    const [row] = await this.tx.withTx((tx) => tx.select().from(users).where(eq(users.email, email)));
    return row;
  }

  /** Locks the company's users so two admins cannot demote each other at once. */
  lockAll() {
    return this.tx.withTx((tx) => tx.select().from(users).where(isNull(users.revokedAt)).for('update'));
  }

  async savedGrants(): Promise<Partial<Record<RoleSlug, RoleGrants>>> {
    const rows = await this.tx.withTx((tx) => tx.select({ slug: roles.slug, grants: roles.grants }).from(roles));
    return Object.fromEntries(rows.map((r) => [r.slug, r.grants as RoleGrants]));
  }

  async insert(values: typeof users.$inferInsert) {
    const [row] = await this.tx.withTx((tx) => tx.insert(users).values(values).returning());
    return row;
  }

  /** `undefined` when `version` is given and no longer current. */
  async update(id: string, values: Partial<typeof users.$inferInsert>, version?: number) {
    const current = await this.find(id);
    if (!current) return undefined;
    const [row] = await this.tx.withTx((tx) =>
      tx
        .update(users)
        .set({ ...values, version: current.version + 1 })
        .where(and(eq(users.id, id), eq(users.version, version ?? current.version)))
        .returning(),
    );
    await this.bus.bust();
    return row;
  }

  loginEvents(userId: string, limit: number, before?: string) {
    return this.tx.withTx((tx) =>
      tx
        .select({ id: loginEvents.id, at: loginEvents.at, ip: loginEvents.ip, device: loginEvents.device, success: loginEvents.success })
        .from(loginEvents)
        .where(and(eq(loginEvents.userId, userId), before ? lt(loginEvents.id, before) : undefined))
        .orderBy(desc(loginEvents.id))
        .limit(limit),
    );
  }
}
