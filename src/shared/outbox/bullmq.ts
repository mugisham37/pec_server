import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { OutboxTransport, type OutboxMessage } from '@nestjs/outbox';
import type { Job, Queue } from 'bullmq';
import { PostgresIdempotencyStore } from '../idempotency/idempotency.store.js';
import { CompanyContext } from '../tenancy.js';
import { DomainEventHandlers } from './events.js';

export const EVENTS_QUEUE = 'domain-events';
const CLEANUP = 'idempotency-cleanup';

/** Outbox -> BullMQ: one job per handler, so one handler's retry never re-runs another. */
@Injectable()
export class BullMqTransport extends OutboxTransport {
  constructor(
    @InjectQueue(EVENTS_QUEUE) private readonly queue: Queue,
    private readonly handlers: DomainEventHandlers,
  ) {
    super();
  }

  async publish(message: OutboxMessage) {
    await this.queue.addBulk(
      this.handlers.names(message.topic).map((handler) => ({
        name: message.topic,
        data: { handler, id: message.id, payload: message.payload, headers: message.headers },
        opts: {
          jobId: `${message.id}_${handler}`, // a relay redelivery is the same job
          attempts: 8,
          backoff: { type: 'exponential', delay: 5_000 },
          removeOnComplete: { age: 86_400 },
          removeOnFail: false,
        },
      })),
    );
  }
}

type EventJob = { handler: string; id: string; payload: unknown; headers: Record<string, string> };

@Processor(EVENTS_QUEUE, { concurrency: 10 })
export class DomainEventsProcessor extends WorkerHost implements OnApplicationBootstrap {
  constructor(
    @InjectQueue(EVENTS_QUEUE) private readonly queue: Queue,
    private readonly handlers: DomainEventHandlers,
    private readonly idempotency: PostgresIdempotencyStore,
  ) {
    super();
  }

  async onApplicationBootstrap() {
    // A BullMQ job scheduler fires once per interval however many workers run.
    await this.queue.upsertJobScheduler(CLEANUP, { every: 3_600_000 }, { name: CLEANUP });
  }

  async process(job: Job<EventJob>) {
    if (job.name === CLEANUP) return this.idempotency.purge();
    const { handler, id, payload, headers } = job.data;
    const run = this.handlers.get(job.name, handler);
    if (!run) throw new Error(`No handler ${handler} for ${job.name}`);
    await CompanyContext.run({ companyId: headers.companyId, userId: headers.userId }, async () => run(payload, { id }));
  }
}
