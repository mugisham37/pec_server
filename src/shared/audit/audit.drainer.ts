import { Inject, Injectable, Logger, type OnApplicationBootstrap, type OnApplicationShutdown } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import type { Redis } from 'ioredis';
import type { Database } from '../../database/database.module.js';
import { auditQueue } from '../../database/schema/index.js';
import { REDIS } from '../redis.module.js';
import { AuditService } from './audit.service.js';

export const WORKER_HEARTBEAT = 'pec:worker:heartbeat';
const EVERY_MS = 250;

/** Worker only: chains queued audit events and says the worker is alive. */
@Injectable()
export class AuditDrainer implements OnApplicationBootstrap, OnApplicationShutdown {
  private readonly logger = new Logger('AuditDrainer');
  private timer?: NodeJS.Timeout;
  private stopped = false;

  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly audit: AuditService,
  ) {}

  onApplicationBootstrap() {
    // setTimeout chain, so a slow tick never overlaps the next one.
    const tick = async () => {
      try {
        await this.redis.set(WORKER_HEARTBEAT, Date.now(), 'EX', 30);
        for (const { companyId } of await this.db.selectDistinct({ companyId: auditQueue.companyId }).from(auditQueue)) await this.audit.drain(companyId);
      } catch (error) {
        this.logger.error('Audit drain failed', error instanceof Error ? error.stack : String(error));
      }
      if (!this.stopped) this.timer = setTimeout(tick, EVERY_MS);
    };
    void tick();
  }

  onApplicationShutdown() {
    this.stopped = true;
    clearTimeout(this.timer);
  }
}
