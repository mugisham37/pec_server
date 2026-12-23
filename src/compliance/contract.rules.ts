import { addDays } from '../domain/dates.js';
import { CONTRACT_APPROVAL_THRESHOLD } from '../domain/rules.js';

export const CONTRACT_EXPIRING_DAYS = 90;
type Term = { status: 'draft' | 'pending-approval' | 'active' | 'terminated'; end: string | null };

export function contractState(c: Term, asOf: string) {
  if (c.status !== 'active') return c.status;
  if (c.end && c.end < asOf) return 'expired' as const;
  if (c.end && c.end <= addDays(asOf, CONTRACT_EXPIRING_DAYS)) return 'expiring' as const;
  return 'active' as const;
}

/** Whole months between start and end (inclusive end); monthly value, or null for commission-only / open-ended. */
export function contractMonthly(c: { start: string; end: string | null; value: bigint }): bigint | null {
  if (!c.end || !c.value) return null;
  const [y1, m1, d1] = c.start.split('-').map(Number);
  const [y2, m2, d2] = c.end.split('-').map(Number);
  const months = BigInt(Math.max(1, (y2 - y1) * 12 + (m2 - m1) + (d2 >= d1 - 1 ? 1 : 0)));
  return (c.value * 2n + months) / (months * 2n);
}

/** Why a draft can't be signed yet, or undefined. `approval` is the latest round, if any. */
export function signBlocker(value: bigint, approval: { status: string; amount: bigint } | undefined): string | undefined {
  if (approval?.status === 'pending') return 'It is waiting for approval.';
  const approved = approval?.status === 'approved' && approval.amount >= value;
  if (value > BigInt(CONTRACT_APPROVAL_THRESHOLD) && !approved) return 'Send it for approval first.';
  return undefined;
}
