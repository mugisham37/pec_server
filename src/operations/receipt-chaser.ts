import { Injectable, type OnModuleInit } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import { TxService } from '../database/tx.service.js';
import { requisitions } from '../database/schema/operations.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { Clock } from '../shared/clock.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { CHASE_EVERY_DAYS, MAX_CHASES, RECEIPTS_DUE } from './events.js';

/** Worker side of the receipt reminders: one delayed event per paid requisition, re-armed until reconciled. */
@Injectable()
export class ReceiptChaser implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly handlers: DomainEventHandlers,
    private readonly outbox: OutboxService,
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
  ) {}

  onModuleInit() {
    this.handlers.on(RECEIPTS_DUE, 'chase', ({ requisitionId, attempt }) => this.chase(requisitionId, attempt));
  }

  chase(requisitionId: string, attempt: number) {
    return this.tx.withTx(async (tx) => {
      const [r] = await tx.select().from(requisitions).where(eq(requisitions.id, requisitionId));
      if (r?.status !== 'paid' && r?.status !== 'receipts-submitted') return;
      // With Finance right now: stay armed in case the receipts come back.
      if (r.status === 'paid') {
        await this.notify.notify(tx, {
          userIds: [r.requesterId],
          type: 'reminder',
          module: 'operations',
          title: `Receipts for ${r.ref}`,
          body: `Please upload the receipts for ${r.title}.`,
          href: `/requisitions/${r.ref}/receipts`,
        });
        await this.audit.record({ action: 'update', entity: 'requisition', entityId: r.id, entityRef: r.ref, summary: `Automatic receipt reminder ${attempt}` });
      }
      if (attempt < MAX_CHASES) {
        await this.outbox.enqueue(tx, {
          type: RECEIPTS_DUE,
          payload: { requisitionId, attempt: attempt + 1 },
          availableAt: new Date(this.clock.now().getTime() + CHASE_EVERY_DAYS * 86_400_000),
        });
      }
    });
  }
}
