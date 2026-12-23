import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CommsService } from '../comms/comms.service.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import './ecommerce.events.js';

/** Outside calls, made by the worker after the transaction that asked for them committed. */
@Injectable()
export class PaymentsHandlers implements OnModuleInit {
  constructor(
    private readonly events: DomainEventHandlers,
    private readonly comms: CommsService,
  ) {}

  onModuleInit() {
    this.events.on('shop.sms', 'shop-sms', (p) => this.comms.send('generic', { phone: p.phone }, {}, undefined, { channels: ['sms'], text: p.text }));
  }
}
