import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { eq } from 'drizzle-orm';
import { z } from 'zod';
import { CommsWebhooks } from '../comms/comms.webhooks.js';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { paymentAttempts, providerEvents } from '../database/schema/payments.js';
import { TxService } from '../database/tx.service.js';
import { ProviderRegistry } from '../providers/provider-registry.js';
import { webhookReference, type Hook, type ProviderName } from '../providers/provider.types.js';
import { same } from '../providers/http.js';
import { hmac, sha256 } from '../shared/auth/secrets.js';
import { AppError } from '../shared/errors.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import './payment.events.js';

type CommsProvider = Parameters<CommsWebhooks['handle']>[0];
/** A signed callback about an attempt older than this is kept for audit but not acted on; reconciliation settles late money. */
export const REPLAY_WINDOW_MS = 72 * 3_600_000;
export const isCommsProvider = (p: string): p is CommsProvider => ['africastalking', 'pindo', 'whatsapp', 'simulator'].includes(p);
const KEEP = (headers: Hook['headers']) => Object.fromEntries(Object.entries(headers).filter(([k]) => k !== 'authorization' && k !== 'cookie'));

/** Check the signature, store the raw call once, leave the work to a job. */
@Injectable()
export class WebhooksService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly tx: TxService,
    private readonly providers: ProviderRegistry,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<Env, true>,
    private readonly comms: CommsWebhooks,
  ) {}

  /** Delivery reports are unsigned by the SMS gateways: the callback URL carries `?token=`. */
  commsToken(provider: string) {
    return hmac(this.config.get('PII_KEY', { infer: true }), `comms-hook:${provider}`);
  }

  async receive(provider: ProviderName | CommsProvider, hook: Hook) {
    if (isCommsProvider(provider)) {
      const ok = same(hook.query.token, this.commsToken(provider));
      await this.db.insert(providerEvents).values(this.event(provider, hook, ok)).onConflictDoNothing();
      if (!ok) throw new AppError('forbidden', 'Bad signature.');
      await this.comms.handle(provider, hook.body);
      return { received: true };
    }
    const reference = webhookReference(hook.body);
    const [attempt] = reference && z.uuid().safeParse(reference).success ? await this.db.select().from(paymentAttempts).where(eq(paymentAttempts.id, reference)) : [];
    if (!attempt) {
      await this.db.insert(providerEvents).values(this.event(provider, hook, false)).onConflictDoNothing();
      return { received: true };
    }
    const { adapter } = await this.providers.payment(provider, attempt.companyId);
    const ok = attempt.provider === provider && adapter.verifyWebhook(hook, attempt.id);
    await CompanyContext.run({ companyId: attempt.companyId }, () =>
      this.tx.withTx(async (tx) => {
        const [stored] = await tx
          .insert(providerEvents)
          .values({ ...this.event(provider, hook, ok), companyId: attempt.companyId, attemptId: attempt.id })
          .onConflictDoNothing()
          .returning({ id: providerEvents.id });
        // A redelivery conflicts on the dedupe key and queues nothing.
        if (stored && ok && Date.now() - attempt.createdAt.getTime() < REPLAY_WINDOW_MS) await this.outbox.enqueue(tx, { type: 'payment.webhook', payload: { eventId: stored.id, attemptId: attempt.id } });
      }),
    );
    if (!ok) throw new AppError('forbidden', 'Bad signature.');
    return { received: true };
  }

  /** A forged copy gets its own key, so it can never shadow the genuine delivery. */
  private event(provider: string, hook: Hook, signatureOk: boolean) {
    return { provider, signatureOk, dedupeKey: `${signatureOk ? '' : 'bad:'}${sha256(hook.raw)}`, headers: KEEP(hook.headers), raw: hook.raw.slice(0, 20_000) };
  }
}
