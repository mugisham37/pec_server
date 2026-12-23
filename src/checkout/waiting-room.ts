import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { REDIS } from '../shared/redis.module.js';

/** How long an admitted shopper has to buy. */
const PASS_MS = 10 * 60_000;

/** KEYS: queue, admitted. Lets the longest waiting in as passes free up; returns the caller's place (0 = in). */
const STEP = `
local now, pass, max, token = tonumber(ARGV[1]), tonumber(ARGV[2]), tonumber(ARGV[3]), ARGV[4]
redis.call('ZREMRANGEBYSCORE', KEYS[2], '-inf', now)
local free = max - redis.call('ZCARD', KEYS[2])
if free > 0 then
  local next = redis.call('ZPOPMIN', KEYS[1], free)
  for i = 1, #next, 2 do redis.call('ZADD', KEYS[2], now + pass, next[i]) end
end
if redis.call('ZSCORE', KEYS[2], token) then return 0 end
local rank = redis.call('ZRANK', KEYS[1], token)
if not rank then return -1 end
return rank + 1`;

@Injectable()
export class WaitingRoom {
  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  private keys(eventId: string) {
    return [`wr:${eventId}:queue`, `wr:${eventId}:in`] as const;
  }

  async join(eventId: string): Promise<string> {
    const token = uuidv7();
    const [queue] = this.keys(eventId);
    await this.redis.zadd(queue, Date.now(), token);
    await this.redis.pexpire(queue, 24 * 3_600_000);
    return token;
  }

  async status(eventId: string, max: number, token: string) {
    const position = (await this.redis.eval(STEP, 2, ...this.keys(eventId), Date.now(), PASS_MS, max, token)) as number;
    if (position < 0) throw new AppError('not-found', 'Your place in the queue expired. Join again.');
    return position ? { status: 'waiting' as const, position } : { status: 'admitted' as const, position: 0 };
  }

  async assertAdmitted(eventId: string, token: string | undefined) {
    const until = token ? await this.redis.zscore(this.keys(eventId)[1], token) : null;
    if (!until || Number(until) < Date.now()) throw new AppError('forbidden', 'Join the queue for this event first.');
  }
}
