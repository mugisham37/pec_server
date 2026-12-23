import { Clock } from '../shared/clock.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { UsersService } from './users.service.js';

const row = (id: string, role: string) => ({ id, role, status: 'active', departmentId: null, accessEndsAt: null, approvalLimit: null, version: 1, name: id });
const me = { userId: 'admin', companyId: 'c', role: 'system-admin', departmentId: null, permissions: {} } as unknown as SessionUser;

function service(users: ReturnType<typeof row>[]) {
  const repo = {
    find: async (id: string) => users.find((u) => u.id === id),
    lockAll: async () => users,
    savedGrants: async () => ({}),
    update: vi.fn(),
  };
  return new UsersService(repo as never, {} as never, {} as never, {} as never, {} as never, Clock.at('2026-12-21T09:00:00Z'));
}

describe('UsersService guards', () => {
  it('keeps at least one active system admin', async () => {
    await expect(service([row('admin', 'system-admin')]).setStatus(me, 'admin', 'suspended')).rejects.toThrow('at least one active System admin');
  });
  it('only the CEO touches a CEO account', async () => {
    await expect(service([row('admin', 'system-admin'), row('boss', 'ceo')]).setStatus(me, 'boss', 'suspended')).rejects.toThrow('Only the CEO');
  });
  it('refuses raising your own approval limit', async () => {
    await expect(service([row('admin', 'system-admin')]).update(me, 'admin', { approvalLimit: 1 })).rejects.toThrow('your own approval limit');
  });
});
