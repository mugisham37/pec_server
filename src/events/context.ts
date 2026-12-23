import type { Action } from '../domain/permissions.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';

/** Record-level check: everything here belongs to the events department. */
export const assertEvents = (user: SessionUser, action: Action) => assertCan(user, 'events', action, { department: 'events' });

export function assertOpen(ev: { status: string }) {
  if (ev.status === 'closed') throw new AppError('conflict', 'This event is closed. Its figures are locked.');
}
