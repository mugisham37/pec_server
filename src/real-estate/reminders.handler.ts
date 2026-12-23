/** Worker side of `rent.reminder`: the contact is read at delivery, so no PII sits in the outbox. */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CommsService } from '../comms/comms.service.js';
import { TxService } from '../database/tx.service.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { BookRepository } from './book.repository.js';

declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    'rent.reminder': { tenantId: string; channel: 'sms' | 'email'; message: string };
  }
}

@Injectable()
export class RentReminderHandler implements OnModuleInit {
  constructor(
    private readonly handlers: DomainEventHandlers,
    private readonly tx: TxService,
    private readonly books: BookRepository,
    private readonly comms: CommsService,
  ) {}

  onModuleInit() {
    this.handlers.on('rent.reminder', 'send', async ({ tenantId, channel, message }) => {
      const [tenant] = await this.tx.withTx((tx) => this.books.tenants(tx, { ids: [tenantId] }));
      if (!tenant) return;
      const { name, contact } = tenant;
      await this.comms.send('rent.overdue', { name, phone: contact.phone, email: contact.email }, {}, { type: 'tenant', id: tenantId }, { channels: [channel], subject: 'Rent reminder', text: message });
    });
  }
}
