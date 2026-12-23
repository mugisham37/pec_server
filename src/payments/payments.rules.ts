import { AppError } from '../shared/errors.js';
import type { INTENT_STATUSES } from '../database/schema/payments.js';

export type IntentStatus = (typeof INTENT_STATUSES)[number];
export type Direction = 'in' | 'out';

/** Money that arrives is a fact: every other state can still become `succeeded` (late MoMo approval). */
const NEXT: Record<IntentStatus, IntentStatus[]> = {
  created: ['pending', 'succeeded', 'cancelled'],
  pending: ['succeeded', 'failed', 'expired', 'cancelled'],
  failed: ['pending', 'succeeded', 'cancelled'],
  expired: ['pending', 'succeeded', 'cancelled'],
  cancelled: ['succeeded'],
  succeeded: [],
};

export const canMove = (from: IntentStatus, to: IntentStatus) => NEXT[from].includes(to);

export function assertMove(from: IntentStatus, to: IntentStatus, direction: Direction = 'in') {
  // Money already sent to a provider may still leave: never cancel or re-send over it.
  const unsafeOut = direction === 'out' && ((from === 'pending' && (to === 'cancelled' || to === 'expired')) || (from === 'expired' && to === 'pending'));
  if (!canMove(from, to) || unsafeOut) throw new AppError('conflict', `A ${from} payment can't become ${to}.`);
}

export const PROVIDER_OF = { momo: 'momo', airtel: 'airtel', card: 'flutterwave' } as const;
export const providerOf = (method: string) => PROVIDER_OF[method as keyof typeof PROVIDER_OF];
export const EXPIRY_MS = 15 * 60_000;
export const pollDelayMs = (n: number) => Math.min(n * 30_000, 3_600_000);
export const MAX_POLLS = 60;
