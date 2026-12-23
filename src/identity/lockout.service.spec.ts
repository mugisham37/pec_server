import { Clock } from '../shared/clock.js';
import { LockoutService } from './lockout.service.js';

function fakeRedis() {
  const data = new Map<string, number>();
  return {
    incr: async (k: string) => (data.set(k, (data.get(k) ?? 0) + 1), data.get(k)!),
    pexpire: async () => 1,
    pttl: async () => 5_000,
    del: async (k: string) => Number(data.delete(k)),
  };
}

describe('LockoutService', () => {
  const service = () => new LockoutService(fakeRedis() as never, Clock.at('2026-12-21T09:00:00Z'));

  it('pauses for 5 seconds after five failures', async () => {
    const lockout = service();
    for (const left of [4, 3, 2, 1, 0]) expect(await lockout.attempt('a@b.rw')).toEqual({ locked: false, triesLeft: left });
    expect(await lockout.attempt('A@B.rw')).toEqual({ locked: true, until: '2026-12-21T09:00:05.000Z' });
  });

  it('starts over after a success', async () => {
    const lockout = service();
    await lockout.attempt('a@b.rw');
    await lockout.clear('a@b.rw');
    expect(await lockout.attempt('a@b.rw')).toEqual({ locked: false, triesLeft: 4 });
  });
});
