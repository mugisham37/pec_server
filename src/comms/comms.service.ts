import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { commPreferences, messages, messageTemplates } from '../database/schema/comms.js';
import { TxService } from '../database/tx.service.js';
import { parties } from '../database/schema/parties.js';
import { decrypt, encrypt } from '../shared/auth/secrets.js';
import { Clock } from '../shared/clock.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { renderTemplate, type TemplateData } from '../shared/template.js';
import { CompanyContext } from '../shared/tenancy.js';
import { CommsProviders } from './comms.providers.js';
import { LANGUAGES, pickTemplate, route, type Channel, type Language } from './comms.rules.js';

declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    'comms.deliver': { messageId: string };
  }
}

export type Recipient = { userId?: string; partyId?: string; phone?: string | null; email?: string | null; name?: string; language?: Language };
export type Related = { type: string; id: string };
export type SendOptions = {
  /** Default: SMS and email, whichever the recipient has. */
  channels?: readonly Channel[];
  /** Wording already written by a person or another module; replaces the template. */
  text?: string;
  subject?: string;
};

@Injectable()
export class CommsService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly outbox: OutboxService,
    private readonly handlers: DomainEventHandlers,
    private readonly providers: CommsProviders,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    this.handlers.on('comms.deliver', 'deliver', ({ messageId }) => this.deliver(messageId));
  }

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }

  /** Writes the messages and queues their delivery with the caller's transaction. Returns their ids. */
  send(eventKey: string, recipient: Recipient, data: TemplateData, related?: Related, options: SendOptions = {}): Promise<string[]> {
    return this.tx.withTx(async (tx) => {
      const { companyId, userId } = CompanyContext.require();
      recipient = await this.withContacts(tx, recipient);
      const language = recipient.language ?? 'en';
      const optedOut = await this.optOuts(tx, recipient);
      const rows = await tx.select().from(messageTemplates).where(eq(messageTemplates.eventKey, eventKey));
      const values = { name: recipient.name ?? '', ...data };
      const ids: string[] = [];
      for (const { channel, address } of route(eventKey, options.channels ?? ['sms', 'email'], recipient, optedOut)) {
        const template = pickTemplate(rows, eventKey, channel, language);
        if (!template) continue;
        const inApp = channel === 'in-app';
        const [row] = await tx
          .insert(messages)
          .values({
            companyId,
            createdBy: userId,
            partyId: recipient.partyId,
            userId: recipient.userId,
            eventKey,
            channel,
            language,
            to: address && encrypt(this.key, address),
            subject: options.subject ?? renderTemplate(template.subject, values),
            body: encrypt(this.key, options.text ?? renderTemplate(template.body, values)),
            status: inApp ? 'delivered' : 'queued',
            ...(inApp && { sentAt: this.clock.now(), deliveredAt: this.clock.now() }),
            entityType: related?.type,
            entityId: related?.id,
          })
          .returning({ id: messages.id });
        if (!inApp) await this.outbox.enqueue(tx, { type: 'comms.deliver', payload: { messageId: row!.id } });
        ids.push(row!.id);
      }
      return ids;
    });
  }

  /** A `partyId` alone is enough: contacts, name and language come from the party. */
  private async withContacts(tx: Tx, r: Recipient): Promise<Recipient> {
    if (!r.partyId || r.phone || r.email) return r;
    const [p] = await tx.select().from(parties).where(eq(parties.id, r.partyId));
    if (!p || p.status !== 'active') return r;
    return {
      ...r,
      name: r.name ?? p.name,
      language: r.language ?? LANGUAGES.find((l) => l === p.language),
      phone: p.phoneEnc && decrypt(this.key, p.phoneEnc),
      email: p.emailEnc && decrypt(this.key, p.emailEnc),
    };
  }

  private async optOuts(tx: Tx, { partyId, userId }: Recipient) {
    const who = partyId ? eq(commPreferences.partyId, partyId) : userId ? eq(commPreferences.userId, userId) : undefined;
    if (!who) return new Set<Channel>();
    const rows = await tx.select({ channel: commPreferences.channel }).from(commPreferences).where(and(who, eq(commPreferences.optOut, true)));
    return new Set<Channel>(rows.map((r) => r.channel));
  }

  async setPreference(subject: { partyId?: string; userId?: string }, channel: Channel, optOut: boolean) {
    const { companyId, userId } = CompanyContext.require();
    await this.tx.withTx((tx) =>
      tx
        .insert(commPreferences)
        .values({ companyId, createdBy: userId, ...subject, channel, optOut })
        .onConflictDoUpdate({
          target: [commPreferences.companyId, subject.partyId ? commPreferences.partyId : commPreferences.userId, commPreferences.channel],
          set: { optOut },
        }),
    );
  }

  /** Worker. The provider call is outside any transaction; a failure is recorded and rethrown so the job retries. */
  async deliver(messageId: string) {
    const [m] = await this.tx.withTx((tx) =>
      tx.select().from(messages).where(and(eq(messages.id, messageId), inArray(messages.status, ['queued', 'failed']))),
    );
    if (!m?.to || m.channel === 'in-app') return;
    const provider = await this.providers.for(m.channel);
    const set = (values: Partial<typeof messages.$inferInsert>) => this.tx.withTx((tx) => tx.update(messages).set(values).where(eq(messages.id, messageId)));
    try {
      const { providerRef } = await provider.send({ to: decrypt(this.key, m.to), subject: m.subject, body: decrypt(this.key, m.body) });
      await set({ status: 'sent', provider: provider.name, providerRef, sentAt: this.clock.now(), error: null });
    } catch (error) {
      await set({ status: 'failed', provider: provider.name, error: error instanceof Error ? error.message.slice(0, 300) : 'Failed' });
      throw error;
    }
  }
}
