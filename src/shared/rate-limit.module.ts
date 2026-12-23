import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD } from '@nestjs/core';
import { ThrottlerGuard, ThrottlerModule } from '@nestjs/throttler';
import type { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import { BotGuard } from './bot-check.js';
import { rateSurface, SURFACE_FACTOR } from './rate-surface.js';
import { REDIS } from './redis.module.js';
import { RedisThrottlerStorage } from './throttler-redis.storage.js';

// shortcut: tracks by IP; track the signed-in user once shared office IPs hit the limit.
@Module({
  imports: [
    ThrottlerModule.forRootAsync({
      inject: [ConfigService, REDIS],
      useFactory: (config: ConfigService<Env, true>, redis: Redis) => ({
        throttlers: [{ ttl: 60_000, limit: (context) => Math.ceil(config.get('THROTTLE_LIMIT', { infer: true }) * SURFACE_FACTOR[rateSurface(context.switchToHttp().getRequest().url)]) }],
        storage: new RedisThrottlerStorage(redis),
      }),
    }),
  ],
  providers: [
    { provide: APP_GUARD, useClass: ThrottlerGuard },
    { provide: APP_GUARD, useClass: BotGuard },
  ],
})
export class RateLimitModule {}
