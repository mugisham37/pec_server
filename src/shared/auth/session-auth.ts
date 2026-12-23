import { AuthenticationRegistry, SessionCookieProvider, type SessionRecord } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gt, isNull } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { companies, impersonations, platformUsers, roles, users } from '../../database/schema/index.js';
import { approvalLimit } from '../../domain/rules.js';
import type { RoleGrants } from '../../domain/permissions.js';
import type { RoleSlug } from '../../domain/people.js';
import { CacheBus } from '../cache-bus.js';
import { Clock } from '../clock.js';
import { TtlCache } from '../ttl-cache.js';
import type { SessionUser } from './session-user.js';

export type Principal = Omit<SessionUser, 'mfa'>;

declare module '@nestjs/authentication' {
  interface AuthenticationTypes {
    user: Principal;
  }
}

/** Session and MFA stores key platform users as `p:<id>`, company users by their id. */
export const platformKey = (id: string) => `p:${id}`;
export const platformId = (key: string) => (key.startsWith('p:') ? key.slice(2) : null);
export const IMPERSONATION_MS = 60 * 60_000;

/** Who the session is, cached 2 s; role, status and company changes clear it through `CacheBus`. */
@Injectable()
export class SessionAuth extends SessionCookieProvider<Principal> {
  private readonly principals = new TtlCache<Principal | null>(2_000);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly clock: Clock,
    registry: AuthenticationRegistry,
    bus: CacheBus,
  ) {
    super();
    bus.on(() => this.principals.clear());
    registry.registerProvider(this, { order: 0 });
  }

  protected async validate(session: SessionRecord): Promise<Principal | null> {
    const pid = platformId(session.userId);
    return this.principals.get(session.userId, () => (pid ? this.platform(pid) : this.company(session.userId)));
  }

  private async company(userId: string): Promise<Principal | null> {
    const [row] = await this.db
      .select({ user: users, companyStatus: companies.status, grants: roles.grants, roleId: roles.id, roleLimit: roles.approvalLimit })
      .from(users)
      .innerJoin(companies, eq(companies.id, users.companyId))
      .leftJoin(roles, and(eq(roles.companyId, users.companyId), eq(roles.slug, users.role)))
      .where(eq(users.id, userId));
    if (!row || row.user.status !== 'active' || row.companyStatus !== 'active') return null;
    const { user } = row;
    if (user.role === 'auditor' && user.accessEndsAt && user.accessEndsAt < this.clock.today()) return null;
    const limit = user.approvalLimit ?? (row.roleId ? row.roleLimit : (approvalLimit(user.role as RoleSlug) ?? 0));
    return {
      userId: user.id,
      companyId: user.companyId,
      role: user.role,
      departmentId: user.departmentId,
      permissions: (row.grants ?? {}) as RoleGrants,
      approvalLimit: limit === null ? null : Number(limit),
      accessEndsAt: user.accessEndsAt,
    };
  }

  private async platform(id: string): Promise<Principal | null> {
    const [admin] = await this.db.select().from(platformUsers).where(eq(platformUsers.id, id));
    if (!admin || admin.status !== 'active') return null;
    const [imp] = await this.db
      .select()
      .from(impersonations)
      .where(
        and(eq(impersonations.platformUserId, id), isNull(impersonations.endedAt), gt(impersonations.startedAt, new Date(this.clock.now().getTime() - IMPERSONATION_MS))),
      )
      .orderBy(desc(impersonations.startedAt))
      .limit(1);
    const target = imp && (await this.company(imp.targetUserId));
    if (target) {
      return {
        ...target,
        platformRole: admin.role,
        impersonating: { impersonationId: imp.id, platformUserId: id, readOnly: imp.readOnly },
      };
    }
    // Least-privileged placeholder: the guard keeps this user off company routes anyway.
    return { userId: id, companyId: '', role: 'auditor', departmentId: null, permissions: {}, approvalLimit: 0, accessEndsAt: null, platformRole: admin.role };
  }
}
