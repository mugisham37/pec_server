import type { DepartmentId } from '../domain/common.js';
import { check, grantFor } from '../domain/permissions.js';
import { toPermissionUser, type SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';

/** Finance sees and works every requisition (pay, reconcile) even where the matrix says "own". */
export const isFinance = (u: SessionUser) => u.role === 'finance-manager' || u.role === 'accountant' || u.role === 'ceo';
export const homeDepartment = (u: SessionUser): DepartmentId =>
  (u.departmentId as DepartmentId | null) ?? (u.role === 'finance-manager' || u.role === 'accountant' ? 'finance' : 'admin');

/** Which rows of the requisitions list this user may see. */
export function viewScope(u: SessionUser): 'all' | 'department' | 'own' | 'none' {
  if (isFinance(u) || u.role === 'auditor') return 'all';
  const grant = grantFor(toPermissionUser(u), 'requisitions', u.permissions);
  if (grant.level === 'none') return 'none';
  const scope = grant.scope ?? (grant.level === 'own' || grant.level === 'department' ? grant.level : undefined);
  return scope ?? 'all';
}

export const canView = (u: SessionUser, r: { requesterId: string; departmentId: string; status: string }, asOf: string) =>
  (r.status !== 'draft' || r.requesterId === u.userId) &&
  (r.requesterId === u.userId ||
    isFinance(u) ||
    u.role === 'auditor' ||
    check(toPermissionUser(u), 'requisitions', 'view', { asOf, grants: u.permissions, ownerId: r.requesterId, department: r.departmentId }).ok);

export function assertRequester(u: SessionUser, r: { requesterId: string }, what: string) {
  if (r.requesterId !== u.userId) throw new AppError('forbidden', `Only the person who asked can ${what} this request.`);
}
