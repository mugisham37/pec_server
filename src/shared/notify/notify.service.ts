import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, inArray } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { decrypt } from '../auth/secrets.js';
import { notificationPrefs, notifications, users } from '../../database/schema/index.js';
import type { Notification, RoleSlug } from '../../domain/people.js';
import { defaultPreferences, LOCKED_NOTIFICATION_EVENTS, type NotificationEvent } from '../../domain/settings.js';
import { DomainEventHandlers } from '../outbox/events.js';
import { OutboxService } from '../outbox/outbox.service.js';
import { RealtimeService } from '../realtime/realtime.service.js';
import { CompanyContext } from '../tenancy.js';
import { CommsService } from '../../comms/comms.service.js';

export type NotifyInput = {
  userIds: string[];
  type: Notification['type'];
  module: Notification['module'];
  title: string;
  body: string;
  /** Path in pec_web, starting with "/". */
  href: string;
  /** Preference row that applies; defaults from `type`. Pass "security" for security alerts. */
  event?: NotificationEvent;
};
export type Channels = { inApp: boolean; email: boolean; sms: boolean };

@Injectable()
export class NotifyService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly outbox: OutboxService,
    private readonly handlers: DomainEventHandlers,
    private readonly comms: CommsService,
    private readonly realtime: RealtimeService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    this.handlers.on('notification.created', 'realtime', (n) =>
      this.realtime.publish(CompanyContext.require().companyId, n.userId, { type: 'notification', data: { title: n.title, href: n.href } }),
    );
    this.handlers.on('notification.created', 'mail', async (n) => {
      if (!n.email) return;
      const [user] = await this.tx.withTx((tx) => tx.select({ email: users.email, status: users.status }).from(users).where(eq(users.id, n.userId)));
      if (user?.status !== 'active') return;
      const link = new URL(n.href, this.config.get('APP_ORIGIN', { infer: true }));
      await this.comms.send('generic', { userId: n.userId, email: user.email }, {}, undefined, { channels: ['email'], subject: n.title, text: `${n.body}\n\n${link}` });
    });
    this.handlers.on('notification.created', 'sms', async (n) => {
      if (!n.sms) return;
      const [user] = await this.tx.withTx((tx) => tx.select({ phone: users.phoneEnc, status: users.status }).from(users).where(eq(users.id, n.userId)));
      if (user?.status !== 'active' || !user.phone) return;
      const phone = decrypt(this.config.get('PII_KEY', { infer: true }), user.phone);
      await this.comms.send('generic', { userId: n.userId, phone }, {}, undefined, { channels: ['sms'], subject: n.title, text: n.title });
    });
  }

  /** Writes the in-app rows and queues mail/live updates, all with the caller's transaction. */
  async notify(tx: Tx, input: NotifyInput) {
    const ids = [...new Set(input.userIds)];
    if (!ids.length) return;
    const { companyId, userId: actor } = CompanyContext.require();
    const event = input.event ?? (input.type === 'system' ? 'reminder' : input.type);
    const people = await tx.select({ id: users.id, role: users.role }).from(users).where(inArray(users.id, ids));
    for (const person of people) {
      const channels = (await this.preferences(tx, person.id, person.role))[event];
      const { title, body, href } = input;
      if (channels.inApp) {
        await tx.insert(notifications).values({ companyId, userId: person.id, type: input.type, module: input.module, title, body, href, createdBy: actor });
      }
      await this.outbox.enqueue(tx, {
        type: 'notification.created',
        payload: { userId: person.id, title, body, href, email: channels.email, sms: channels.sms },
      });
    }
  }

  async preferences(tx: Tx, userId: string, role: RoleSlug): Promise<Record<NotificationEvent, Channels>> {
    const merged = { ...defaultPreferences({ id: userId, role }, '').notifications } as Record<NotificationEvent, Channels>;
    for (const row of await tx.select().from(notificationPrefs).where(eq(notificationPrefs.userId, userId))) {
      merged[row.event as NotificationEvent] = { inApp: row.inApp, email: row.email, sms: row.sms };
    }
    return merged;
  }

  async savePreferences(tx: Tx, userId: string, prefs: Partial<Record<NotificationEvent, Channels>>) {
    const { companyId } = CompanyContext.require();
    for (const [event, channels] of Object.entries(prefs) as [NotificationEvent, Channels][]) {
      const locked = LOCKED_NOTIFICATION_EVENTS.includes(event);
      const value = { ...channels, ...(locked && { inApp: true, email: true }) };
      await tx
        .insert(notificationPrefs)
        .values({ companyId, userId, event, ...value })
        .onConflictDoUpdate({ target: [notificationPrefs.userId, notificationPrefs.event], set: value });
    }
  }
}
