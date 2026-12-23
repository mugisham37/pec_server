import type { Action } from '../domain/permissions.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';

export const DEPT = 'ecommerce' as const;

/** Record-level check: shop records belong to the e-commerce department. */
export const allow = (user: SessionUser, action: Action = 'edit') => assertCan(user, 'ecommerce', action, { department: DEPT });

/** Supervisor sign-off at shop level: the store manager, or anyone the matrix lets approve. */
export const supervise = (user: SessionUser) => allow(user, user.role === 'department-manager' ? 'edit' : 'approve');

/** Cost, margin and profit are for managers and finance, not shop staff. */
export const seesCost = (user: SessionUser) => user.role !== 'department-staff' && user.role !== 'door-staff';

export const tenant = () => {
  const { companyId, userId } = CompanyContext.require();
  return { companyId, createdBy: userId! };
};

export function found<T>(row: T | undefined, what: string): T {
  if (!row) throw new AppError('not-found', `${what} not found.`);
  return row;
}

export function assertVersion(row: { version: number }, ifMatch: number | undefined) {
  if (ifMatch !== undefined && row.version !== ifMatch) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
}

export const UNDO_MINUTES = 10;
