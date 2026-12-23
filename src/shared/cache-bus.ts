import { Inject, Injectable, type OnModuleDestroy, type OnModuleInit } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { REDIS } from './redis.module.js';

const CHANNEL = 'pec:invalidate';

/** Tells every process to drop its short-lived caches. `bust()` after the change has committed. */
@Injectable()
export class CacheBus implements OnModuleInit, OnModuleDestroy {
  private readonly listeners: (() => void)[] = [];
  private sub?: Redis;

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  async onModuleInit() {
    this.sub = this.redis.duplicate();
    this.sub.on('message', () => this.clear());
    // Without Redis the 2 s expiry still bounds staleness.
    await this.sub.subscribe(CHANNEL).catch(() => undefined);
  }

  onModuleDestroy() {
    this.sub?.disconnect();
  }

  on(listener: () => void) {
    this.listeners.push(listener);
  }

  private clear() {
    for (const listener of this.listeners) listener();
  }

  /** shortcut: clears everything, not one key; the caches live for seconds. */
  async bust() {
    this.clear();
    await this.redis.publish(CHANNEL, '1').catch(() => undefined);
  }
}
