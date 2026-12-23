import type { ExecutionContext } from '@nestjs/common';
import { Clock } from '../clock.js';
import { AccessGuard } from './access.guard.js';
import type { Access } from './decorators.js';
import { hmac } from './secrets.js';
import type { Principal } from './session-auth.js';

const base: Principal = { userId: 'u1', companyId: 'c1', role: 'accountant', departmentId: null, permissions: {}, approvalLimit: 0, accessEndsAt: null };

function run(access: Access | undefined, user: Partial<Principal> = {}, req: { method?: string; csrf?: string } = {}) {
  const guard = new AccessGuard(
    { getAllAndOverride: () => access } as never,
    { get: () => 'secret' } as never,
    Clock.at('2026-12-21T09:00:00+02:00'),
    { canActivate: async () => true } as never,
    { assert: async () => undefined } as never,
  );
  const request = {
    method: req.method ?? 'GET',
    headers: { 'x-csrf-token': req.csrf },
    user: { ...base, ...user },
    session: { id: 's1' },
  };
  const context = { getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => request }) };
  return () => guard.canActivate(context as unknown as ExecutionContext);
}

describe('AccessGuard', () => {
  const view: Access = { kind: 'can', module: 'transactions', action: 'view' };

  it('denies a route that declares nothing', async () => { await expect(run(undefined)()).rejects.toThrow('declares no permission'); });
  it('allows a permitted role', async () => { await expect(run(view)()).resolves.toBe(true); });
  it('denies a role without the module', async () => { await expect(run(view, { role: 'door-staff', departmentId: 'events' })()).rejects.toThrow('no-access'); });
  it('honours saved company grants', async () => { await expect(run(view, { permissions: { transactions: { level: 'none' } } })()).rejects.toThrow('no-access'); });
  it('needs CSRF on writes', async () => {
    const signedIn: Access = { kind: 'signed-in' };
    await expect(run(signedIn, {}, { method: 'POST' })()).rejects.toThrow('CSRF');
    await expect(run(signedIn, {}, { method: 'POST', csrf: hmac('secret', 's1') })()).resolves.toBe(true);
  });
  it('lets a platform owner reach platform routes without a second factor', async () => {
    await expect(run({ kind: 'platform', roles: ['platform-owner'] }, { platformRole: 'platform-owner' })()).resolves.toBe(true);
  });
  it('keeps platform and company routes apart', async () => {
    await expect(run({ kind: 'platform', roles: ['platform-owner'] })()).rejects.toThrow('Platform access only');
    await expect(run(view, { platformRole: 'platform-owner' })()).rejects.toThrow('No company');
  });
  it('blocks writes while impersonating read-only', async () => {
    const impersonating = { impersonationId: 'i', platformUserId: 'p', readOnly: true };
    await expect(run({ kind: 'signed-in' }, { platformRole: 'platform-owner', impersonating }, { method: 'POST', csrf: hmac('secret', 's1') })()).rejects.toThrow('read-only');
  });
});
