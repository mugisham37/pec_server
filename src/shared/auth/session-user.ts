import type { RoleSlug } from '../../domain/people.js';
import { check, type Action, type CanContext, type Module, type PermissionUser, type RoleGrants } from '../../domain/permissions.js';
import { kigaliDate } from '../../domain/dates.js';
import { AppError } from '../errors.js';

export type PlatformRole = 'platform-owner' | 'platform-support';
export type Impersonation = { impersonationId: string; platformUserId: string; readOnly: boolean };

export type SessionUser = {
  /** The company user id; for a platform user that is not impersonating, the platform user id. */
  userId: string;
  /** '' for a platform user that is not impersonating (such a user reaches no company route). */
  companyId: string;
  role: RoleSlug;
  departmentId: string | null;
  /** Saved cells of the company role matrix; missing modules use the default MATRIX. */
  permissions: RoleGrants;
  /** null = unlimited, 0 = cannot approve. */
  approvalLimit: number | null;
  accessEndsAt: string | null;
  mfa: boolean;
  platformRole?: PlatformRole;
  impersonating?: Impersonation;
};

export const MFA_ROLES: readonly RoleSlug[] = ['ceo', 'system-admin', 'finance-manager'];
export const mfaRequired = (u: Pick<SessionUser, 'role' | 'platformRole'>) => !!u.platformRole || MFA_ROLES.includes(u.role);

export const toPermissionUser = (u: SessionUser): PermissionUser => ({
  id: u.userId,
  role: u.role,
  department: (u.departmentId ?? undefined) as PermissionUser['department'],
  status: 'active',
  accessEndsAt: u.accessEndsAt ?? undefined,
  // check() reads undefined as "use the role default", so unlimited must be a number.
  approvalLimit: u.approvalLimit ?? Number.MAX_SAFE_INTEGER,
});

/** Record-level check for services: pass department, ownerId, amount, requesterId of the record. */
export function assertCan(user: SessionUser, module: Module, action: Action, ctx: Partial<Omit<CanContext, 'grants'>> = {}) {
  const result = check(toPermissionUser(user), module, action, { asOf: kigaliDate(new Date()), ...ctx, grants: user.permissions });
  if (!result.ok) throw new AppError('forbidden', `You can't do that (${result.reason}).`);
}
