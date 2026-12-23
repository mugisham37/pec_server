import { Redis } from 'ioredis';
import { HoldStore } from './holds.js';

// Needs the dev Redis (`pnpm db:up`).
describe('HoldStore', () => {
  const redis = new Redis('redis://localhost:6382', { db: 6, lazyConnect: true, maxRetriesPerRequest: 1 });
  const store = new HoldStore(redis);
  const key = `test:hold:${process.pid}:${Date.now()}`;
  const other = `${key}:b`;
  const later = () => new Date(Date.now() + 60_000);
  afterAll(async () => {
    await redis.del(key, other);
    redis.disconnect();
  });

  it('never oversells under concurrency', async () => {
    const results = await Promise.all(Array.from({ length: 20 }, (_, i) => store.acquire(`t${i}`, [{ key, qty: 1, limit: 5 }], later())));
    expect(results.filter((r) => r === -1)).toHaveLength(5);
  });

  it('holds a cart entirely or not at all, and frees on release and expiry', async () => {
    expect(await store.acquire('x', [{ key: other, qty: 1, limit: 1 }, { key, qty: 1, limit: 5 }], later())).toBe(1);
    expect(await redis.zcard(other)).toBe(0);
    expect(await store.acquire('y', [{ key: other, qty: 1, limit: 1 }], new Date(Date.now() + 1000))).toBe(-1);
    expect(await store.acquire('z', [{ key: other, qty: 1, limit: 1 }], later())).toBe(0);
    expect(await store.acquire('z', [{ key: other, qty: 1, limit: 1 }], later(), new Date(Date.now() + 2000))).toBe(-1);
    await store.release('z', [{ key: other, qty: 1 }]);
    expect(await redis.zcard(other)).toBe(0);
  });
});
