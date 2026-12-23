import { Inject, Injectable } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from '../shared/redis.module.js';
import { sha256 } from '../shared/auth/secrets.js';
import { Clock } from '../shared/clock.js';

export const MAX_TRIES = 5;
// Short on purpose: a pause after repeated misses, not a long lockout.
export const LOCK_MS = 5_000;

export type Attempt = { locked: false; triesLeft: number } | { locked: true; until: string };

/**
 * Counted per email whether or not the account exists (no enumeration), and before the
 * password is checked, so parallel guesses cannot outrun the limit.
 */
@Injectable()
export class LockoutService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly clock: Clock,
  ) {}

  private key = (email: string) => `auth:fail:${sha256(email.toLowerCase())}`;

  /** Call before verifying. `triesLeft` is what remains if this attempt fails. */
  async attempt(email: string): Promise<Attempt> {
    const key = this.key(email);
    const n = await this.redis.incr(key);
    // The window starts at the first failure and restarts when the lock is set.
    if (n === 1 || n === MAX_TRIES) await this.redis.pexpire(key, LOCK_MS);
    return n > MAX_TRIES ? this.locked(key) : { locked: false, triesLeft: MAX_TRIES - n };
  }

  async locked(emailKey: string): Promise<{ locked: true; until: string }> {
    const ttl = await this.redis.pttl(emailKey);
    return { locked: true, until: new Date(this.clock.now().getTime() + (ttl > 0 ? ttl : LOCK_MS)).toISOString() };
  }

  /** The result of a failed attempt that used the last try. */
  lockedFor = (email: string) => this.locked(this.key(email));

  async clear(email: string) {
    await this.redis.del(this.key(email));
  }
}
