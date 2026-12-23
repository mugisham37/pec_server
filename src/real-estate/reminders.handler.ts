/** Worker side of `rent.reminder`: the contact is read at delivery, so no PII sits in the outbox. */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { Mailer } from '@nestjs/mail';
import { TxService } from '../database/tx.service.js';
import { SmsAdapter } from '../shared/notify/sms.adapter.js';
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
    private readonly mailer: Mailer,
    private readonly sms: SmsAdapter,
  ) {}

  onModuleInit() {
    this.handlers.on('rent.reminder', 'send', async ({ tenantId, channel, message }) => {
      const [tenant] = await this.tx.withTx((tx) => this.books.tenants(tx, { ids: [tenantId] }));
      const to = channel === 'sms' ? tenant?.contact.phone : tenant?.contact.email;
      if (!to) return;
      if (channel === 'sms') await this.sms.send(to, message);
      else await this.mailer.send({ to, subject: 'Rent reminder', text: message });
    });
  }
}
