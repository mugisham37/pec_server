import { eq } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { roles, users } from '../../database/schema/index.js';
import type { PermissionUser, RoleGrants } from '../../domain/permissions.js';
import { approvalLimit } from '../../domain/rules.js';
import { AppError } from '../errors.js';
import { CompanyContext } from '../tenancy.js';

export type Actor = PermissionUser & { name: string; grants?: RoleGrants };

/**
 * A user as the domain permission check wants them, with the company's saved grants and limits.
 * "Unlimited" is MAX_SAFE_INTEGER because `check()` reads null as "use the role default".
 */
export async function loadActor(tx: Tx, userId: string): Promise<Actor> {
  const [row] = await tx
    .select({ user: users, grants: roles.grants, roleLimit: roles.approvalLimit, roleRow: roles.id })
    .from(users)
    .leftJoin(roles, eq(roles.slug, users.role))
    .where(eq(users.id, userId));
  if (!row) throw new AppError('forbidden', 'Unknown user.');
  const { user } = row;
  const fallback = approvalLimit(user.role);
  const limit = user.approvalLimit ?? (row.roleRow ? row.roleLimit : fallback);
  return {
    id: user.id,
    name: user.name,
    role: user.role,
    department: (user.departmentId ?? undefined) as PermissionUser['department'],
    status: user.status,
    accessEndsAt: user.accessEndsAt ?? undefined,
    approvalLimit: limit === null ? Number.MAX_SAFE_INTEGER : limit === undefined ? undefined : Number(limit),
    grants: (row.grants ?? undefined) as RoleGrants | undefined,
  };
}

/** The signed-in user of this request. */
export function currentUserId(): string {
  const { userId } = CompanyContext.require();
  if (!userId) throw new AppError('forbidden', 'Sign in first.');
  return userId;
}
