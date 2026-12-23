import { BullModule } from '@nestjs/bullmq';
import { type DynamicModule, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getDrizzleToken } from '@nestjs/drizzle';
import { IdempotencyModule } from '@nestjs/idempotency';
import { LogMailTransport, MailModule } from '@nestjs/mail';
import { OutboxModule, OutboxStorage } from '@nestjs/outbox';
import { fromDrizzle, PostgresOutboxStore } from '@nestjs/outbox/postgres';
import { ResilienceModule } from '@nestjs/resilience';
import { S3Disk } from '@nestjs/storage';
import { CommsProviders } from '../comms/comms.providers.js';
import { CommsService } from '../comms/comms.service.js';
import { CommsWebhooks } from '../comms/comms.webhooks.js';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { adapterProviders, adapterTokens } from './adapters/adapters.js';
import { ApprovalsController } from './approvals/approvals.controller.js';
import { ApprovalsService } from './approvals/approvals.service.js';
import { ApprovalHandlerRegistry } from './approvals/handlers.js';
import { AuditDrainer } from './audit/audit.drainer.js';
import { AuditService } from './audit/audit.service.js';
import { CommentsController } from './audit/comments.controller.js';
import { CommentsService } from './audit/comments.service.js';
import { idempotencyOptions } from './idempotency/index.js';
import { PostgresIdempotencyStore } from './idempotency/idempotency.store.js';
import { NotifyService } from './notify/notify.service.js';
import { NumberingService } from './numbering/numbering.service.js';
import { BullMqTransport, DomainEventsProcessor, EVENTS_QUEUE } from './outbox/bullmq.js';
import { DomainEventHandlers } from './outbox/events.js';
import { OutboxService } from './outbox/outbox.service.js';
import { EventStreamController } from './realtime/events.controller.js';
import { RealtimeService } from './realtime/realtime.service.js';
import { SearchController } from './search/search.controller.js';
import { SearchService } from './search/search.service.js';
import { PdfService } from './pdf/pdf.service.js';
import { StorageService } from './storage/storage.service.js';

const shared = [
  AuditService,
  OutboxService,
  DomainEventHandlers,
  NumberingService,
  StorageService,
  PdfService,
  NotifyService,
  CommsProviders,
  CommsService,
  CommsWebhooks,
  ApprovalsService,
  ApprovalHandlerRegistry,
  CommentsService,
  SearchService,
  RealtimeService,
];

/** A3 shared services, global. The API serves the controllers; the worker relays and consumes events. */
@Module({})
export class SharedServicesModule {
  static forRoot({ worker }: { worker: boolean }): DynamicModule {
    return {
      module: SharedServicesModule,
      global: true,
      imports: [
        // First, so its interceptor is the outermost global one (the worker only needs the store, for cleanup).
        IdempotencyModule.forRoot(idempotencyOptions),
        ResilienceModule.forRoot(),
        // shortcut: mail is only logged; configure SmtpTransport/SesTransport before production.
        // SMS and WhatsApp providers are chosen in comms/comms.providers.ts.
        MailModule.forRoot({ transport: new LogMailTransport(), from: 'PEC <no-reply@pec.local>' }),
        ...(worker
          ? [
              BullModule.forRootAsync({
                inject: [ConfigService],
                useFactory: (config: ConfigService<Env, true>) => ({ connection: { url: config.get('REDIS_URL', { infer: true }) } }),
              }),
              BullModule.registerQueue({ name: EVENTS_QUEUE }),
              OutboxModule.forRoot({ transports: { bullmq: BullMqTransport }, route: () => 'bullmq', imports: [BullModule.registerQueue({ name: EVENTS_QUEUE })] }),
            ]
          : [OutboxModule.forRoot({ relay: { enabled: false } })]),
      ],
      controllers: worker ? [] : [ApprovalsController, CommentsController, SearchController, EventStreamController],
      providers: [
        ...shared,
        ...adapterProviders,
        PostgresIdempotencyStore,
        {
          provide: S3Disk,
          inject: [ConfigService],
          useFactory: (config: ConfigService<Env, true>) =>
            new S3Disk({
              bucket: config.get('S3_BUCKET', { infer: true }),
              region: config.get('S3_REGION', { infer: true }),
              endpoint: config.get('S3_ENDPOINT', { infer: true }),
              forcePathStyle: true,
              credentials: { accessKeyId: config.get('S3_ACCESS_KEY', { infer: true }), secretAccessKey: config.get('S3_SECRET_KEY', { infer: true }) },
            }),
        },
        {
          provide: PostgresOutboxStore,
          inject: [getDrizzleToken(), OutboxStorage],
          // schema is created by our drizzle migration, never at app start
          useFactory: (db: Database, storage: OutboxStorage) => new PostgresOutboxStore({ executor: fromDrizzle(db), migrate: false }, storage),
        },
        ...(worker ? [DomainEventsProcessor, AuditDrainer] : []),
      ],
      exports: [...shared, ...adapterTokens],
    };
  }
}
