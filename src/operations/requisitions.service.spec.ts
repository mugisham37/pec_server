import { describe, expect, it, vi } from 'vitest';
import { Clock } from '../shared/clock.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { RequisitionsService } from './requisitions.service.js';

const finance = { userId: 'f', companyId: 'c', role: 'finance-manager', departmentId: null, permissions: {}, approvalLimit: 5_000_000, accessEndsAt: null, mfa: true } as SessionUser;
const body = { accountId: 'a', method: 'bank' as const, date: '2026-12-22', reference: 'BK-1234' };

function service(requisition: object) {
  const moveMoney = vi.fn();
  const tx = { withTx: (fn: (t: unknown) => unknown) => fn({}) };
  const repo = { get: vi.fn().mockResolvedValue(requisition) };
  const none = {} as never;
  const s = new RequisitionsService(tx as never, Clock.at('2026-12-22T09:00:00+02:00'), repo as never, none, none, { moveMoney } as never, none, none, none, none, none);
  return { s, moveMoney };
}

describe('pay', () => {
  it.each([
    ['not approved', { ref: 'REQ-1', status: 'pending-approval', requesterId: 'u' }],
    ['already paid', { ref: 'REQ-1', status: 'paid', requesterId: 'u' }],
    ["the payer's own", { ref: 'REQ-1', status: 'approved', requesterId: 'f' }],
  ])('moves no money when the request is %s', async (_, r) => {
    const { s, moveMoney } = service(r);
    await expect(s.pay(finance, 'REQ-1', body)).rejects.toThrow();
    expect(moveMoney).not.toHaveBeenCalled();
  });
});
