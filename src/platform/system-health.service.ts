import { Inject, Injectable, type OnModuleDestroy } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Queue } from 'bullmq';
import { sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { JOBS_QUEUE } from '../jobs/jobs.processor.js';
import { WORKER_HEARTBEAT } from '../shared/audit/audit.drainer.js';
import { EVENTS_QUEUE } from '../shared/outbox/bullmq.js';
import { REDIS } from '../shared/redis.module.js';
import { requestStats } from '../shared/request-stats.js';

@Injectable()
export class SystemHealthService implements OnModuleDestroy {
  private queues?: Queue[];

  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: ConfigService<Env, true>,
  ) {}

  async onModuleDestroy() {
    await Promise.all((this.queues ?? []).map((q) => q.close()));
  }

  /** `api` counts are this process only. */
  async system() {
    const [beat, { queues, outboxLagSeconds }, backlog] = await Promise.all([
      this.redis.get(WORKER_HEARTBEAT),
      this.queueStats(),
      this.db.execute<{ audit: number; dead: number }>(sql`
        select (select count(*)::int from records.audit_queue) as audit,
               (select count(*)::int from nest_outbox.dead_letters) as dead`),
    ]);
    const seen = beat ? Math.round((Date.now() - Number(beat)) / 1000) : null;
    return {
      api: { up: true, uptimeSeconds: Math.round(process.uptime()), memoryMb: Math.round(process.memoryUsage.rss() / 1_048_576), ...requestStats() },
      worker: { up: seen !== null, lastSeenSeconds: seen },
      queues,
      outboxLagSeconds,
      deadLetters: backlog.rows[0]!.dead,
      auditBacklog: backlog.rows[0]!.audit,
    };
  }

  async queueStats() {
    this.queues ??= [EVENTS_QUEUE, JOBS_QUEUE].map((name) => new Queue(name, { connection: { url: this.config.get('REDIS_URL', { infer: true }) } }));
    const queues = await Promise.all(
      this.queues.map(async (q) => {
        const c = await q.getJobCounts('waiting', 'active', 'delayed', 'failed');
        return { name: q.name, waiting: c.waiting ?? 0, active: c.active ?? 0, delayed: c.delayed ?? 0, failed: c.failed ?? 0 };
      }),
    );
    // Messages stay in the outbox until the relay has handed them to the queue.
    const { rows } = await this.db.execute<{ oldest: string | null }>(sql`select min(available_at) as oldest from nest_outbox.messages where available_at <= ${Date.now()}`);
    const oldest = rows[0]?.oldest;
    return { queues, outboxLagSeconds: oldest ? Math.max(0, Math.round((Date.now() - Number(oldest)) / 1000)) : 0 };
  }
}
