import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../shared/redis.module.js';

/**
 * One sorted set per limited thing: member `token|qty`, score = expiry (ms). The script drops expired
 * holds, checks every key, then adds to all of them, so a cart is held entirely or not at all.
 */
const ACQUIRE = `
local now, expiry, token = tonumber(ARGV[1]), tonumber(ARGV[2]), ARGV[3]
for i, key in ipairs(KEYS) do
  redis.call('ZREMRANGEBYSCORE', key, '-inf', now)
  local qty, limit = tonumber(ARGV[2 + i * 2]), tonumber(ARGV[3 + i * 2])
  local held = 0
  for _, m in ipairs(redis.call('ZRANGE', key, 0, -1)) do
    local owner, n = string.match(m, '^(.*)|(%d+)$')
    if owner ~= token then held = held + tonumber(n) end
  end
  if held + qty > limit then return i end
end
for i, key in ipairs(KEYS) do
  redis.call('ZADD', key, expiry, token .. '|' .. ARGV[2 + i * 2])
  if redis.call('PEXPIRETIME', key) < expiry then redis.call('PEXPIREAT', key, expiry) end
end
return 0`;

export type Limit = { key: string; qty: number; limit: number };

@Injectable()
export class HoldStore {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** Index of the first item that doesn't fit, or -1 when everything is held. */
  async acquire(token: string, items: Limit[], expiresAt: Date, now = new Date()): Promise<number> {
    const failed = (await this.redis.eval(ACQUIRE, items.length, ...items.map((i) => i.key), now.getTime(), expiresAt.getTime(), token, ...items.flatMap((i) => [i.qty, i.limit]))) as number;
    return failed - 1;
  }

  async release(token: string, items: { key: string; qty: number }[]) {
    await Promise.all(items.map((i) => this.redis.zrem(i.key, `${token}|${i.qty}`)));
  }
}
