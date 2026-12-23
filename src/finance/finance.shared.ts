import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { accounts } from '../database/schema/finance.js';
import type { DepartmentId } from '../domain/common.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';

/** Department managers only ever see their own department's money. */
export const deptScope = (user: SessionUser) => (user.role === 'department-manager' ? (user.departmentId as DepartmentId) : undefined);

export function found<T>(row: T | undefined, what: string): T {
  if (!row) throw new AppError('not-found', `${what} not found.`);
  return row;
}

export function checkVersion(current: number, ifMatch: number | undefined) {
  if (ifMatch !== undefined && ifMatch !== current) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
}

export const fmt = (n: bigint) => n.toLocaleString('en-US');

export const incomeCodeFor = (d: DepartmentId) => (d === 'ecommerce' ? '4200' : d === 'events' ? '4100' : d === 'real-estate' ? '4000' : '4300');

/** Undo commands are accepted this long after the change. */
export const UNDO_MS = 24 * 3_600_000;
export function assertUndoable(changedAt: Date, now: Date) {
  if (now.getTime() - changedAt.getTime() > UNDO_MS) throw new AppError('conflict', 'Too late to undo. Change it by hand instead.');
}

/** The company account money of this method lands in or leaves from, when the screen didn't pick one. */
export async function accountFor(tx: Tx, method: string | null) {
  const kind = method === 'momo' || method === 'airtel' ? 'momo' : method === 'cash' ? 'cash' : 'bank';
  const rows = await tx.select({ id: accounts.id, name: accounts.name }).from(accounts).where(and(eq(accounts.kind, kind), isNull(accounts.deletedAt))).orderBy(asc(accounts.createdAt), asc(accounts.id));
  const row = rows.find((a) => /airtel/i.test(a.name) === (method === 'airtel')) ?? rows[0];
  if (!row) throw new AppError('invalid', `Add a ${kind} account in Finance first.`);
  return row.id;
}
