import type { ThrottlerStorage } from '@nestjs/throttler';
import type { Redis } from 'ioredis';

// Fixed window + block, atomic. Returns [hits, window ms left, block ms left].
const SCRIPT = `
local blocked = redis.call('PTTL', KEYS[2])
if blocked > 0 then return { tonumber(ARGV[2]) + 1, redis.call('PTTL', KEYS[1]), blocked } end
local hits = redis.call('INCR', KEYS[1])
if hits == 1 then redis.call('PEXPIRE', KEYS[1], ARGV[1]) end
local left = redis.call('PTTL', KEYS[1])
if hits > tonumber(ARGV[2]) then
  local block = tonumber(ARGV[3])
  if block > 0 then redis.call('SET', KEYS[2], 1, 'PX', block) else block = left end
  return { hits, left, block }
end
return { hits, left, 0 }
`;

/** Shared counters so the limit holds across API instances. */
export class RedisThrottlerStorage implements ThrottlerStorage {
  constructor(private readonly redis: Redis) {}

  async increment(key: string, ttl: number, limit: number, blockDuration: number, name: string) {
    const [hits, left, block] = (await this.redis.eval(
      SCRIPT,
      2,
      `throttle:${name}:{${key}}`,
      `throttle:${name}:{${key}}:block`,
      ttl,
      limit,
      blockDuration,
    )) as [number, number, number];
    return {
      totalHits: hits,
      timeToExpire: Math.ceil(Math.max(left, 0) / 1000),
      isBlocked: hits > limit,
      timeToBlockExpire: Math.ceil(Math.max(block, 0) / 1000),
    };
  }
}
