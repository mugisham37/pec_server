import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CommsService } from '../comms/comms.service.js';
import { TxService } from '../database/tx.service.js';
import { ProviderRegistry } from '../providers/provider-registry.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import './ecommerce.events.js';

/** Outside calls, made by the worker after the transaction that asked for them committed. */
@Injectable()
export class PaymentsHandlers implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly events: DomainEventHandlers,
    private readonly providers: ProviderRegistry,
    private readonly comms: CommsService,
    private readonly notify: NotifyService,
  ) {}

  onModuleInit() {
    this.events.on('shop.sms', 'shop-sms', (p) => this.comms.send('generic', { phone: p.phone }, {}, undefined, { channels: ['sms'], text: p.text }));
    this.events.on('shop.payout', 'shop-payout', async (p) => {
      const { adapter } = await this.providers.payment(p.provider);
      // shortcut: a later asynchronous failure is not chased; make returns create a payout intent to track it.
      const result = await adapter.payout({ reference: p.reference, phone: p.phone, amount: BigInt(p.amount), currency: 'RWF' });
      if (result.status !== 'failed') return;
      // The books already show the refund: a person has to pay it another way.
      await this.tx.withTx((tx) =>
        this.notify.notify(tx, {
          userIds: [p.notifyUserId],
          type: 'system',
          module: 'ecommerce',
          title: `Payout ${p.reference} failed`,
          body: `The ${p.provider} payout of ${p.amount} RWF was refused. Pay it by bank or cash.`,
          href: '/ecommerce/returns',
        }),
      );
    });
  }
}
