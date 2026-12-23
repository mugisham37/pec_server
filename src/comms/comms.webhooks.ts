import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, ne } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import { messages } from '../database/schema/comms.js';
import { TxService } from '../database/tx.service.js';
import { parseDeliveryReport } from '../providers/comms/providers.js';
import { Clock } from '../shared/clock.js';
import { CompanyContext } from '../shared/tenancy.js';

/** For the webhook controller, which checks the signature and stores the raw call first. */
@Injectable()
export class CommsWebhooks {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly tx: TxService,
    private readonly clock: Clock,
  ) {}

  /** Safe to repeat: a delivered message is never moved back. Returns how many reports matched. */
  async handle(provider: 'africastalking' | 'pindo' | 'whatsapp' | 'simulator', payload: unknown) {
    let matched = 0;
    for (const u of parseDeliveryReport(provider, payload)) {
      // The report names no company, so this one lookup uses the raw client.
      const [found] = await this.db
        .select({ id: messages.id, companyId: messages.companyId })
        .from(messages)
        .where(and(eq(messages.providerRef, u.providerRef), eq(messages.provider, provider)));
      if (!found) continue;
      matched++;
      await CompanyContext.run({ companyId: found.companyId }, () =>
        this.tx.withTx((tx) =>
          tx
            .update(messages)
            .set({ status: u.status, error: u.error?.slice(0, 300) ?? null, ...(u.status === 'delivered' && { deliveredAt: this.clock.now() }) })
            .where(and(eq(messages.id, found.id), ne(messages.status, 'delivered'))),
        ),
      );
    }
    return matched;
  }
}
