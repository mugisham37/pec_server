import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, desc, eq, like, lt, or } from 'drizzle-orm';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import { messages, messageTemplates } from '../database/schema/comms.js';
import { TxService } from '../database/tx.service.js';
import type { Module } from '../domain/permissions.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { decrypt } from '../shared/auth/secrets.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { decodeCursor, toPage } from '../shared/pagination.js';
import { renderTemplate } from '../shared/template.js';
import { CompanyContext } from '../shared/tenancy.js';
import { DEFAULT_TEMPLATES, SENSITIVE } from './comms.rules.js';
import { CommsService } from './comms.service.js';
import type * as s from './comms.schemas.js';

/** Which module's readers may see a message, by the start of its event key. The rest needs settings. */
const PREFIXES: [Module, string[]][] = [
  ['real-estate', ['rent.', 'notice.', 'maintenance.', 'application.', 'viewing.']],
  ['events', ['ticket.', 'event.']],
  ['ecommerce', ['order.']],
  ['transactions', ['payout.', 'statement.']],
  ['taxes', ['payslip.']],
  ['parties', ['support.']],
  ['settings', ['generic', 'account.', 'otp.']],
];

const allowed = (user: SessionUser, module: Module) => {
  try {
    assertCan(user, module, 'view');
    return true;
  } catch {
    return false;
  }
};

const mask = (to: string) => (to.includes('@') ? to.replace(/^(.).*(@.*)$/, '$1***$2') : `***${to.slice(-3)}`);

@Injectable()
export class CommsAdminService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<Env, true>,
    private readonly comms: CommsService,
  ) {}

  templates() {
    return this.tx.withTx(async (tx) => ({
      items: await tx.select().from(messageTemplates).orderBy(asc(messageTemplates.eventKey), asc(messageTemplates.channel), asc(messageTemplates.language)),
      eventKeys: Object.keys(DEFAULT_TEMPLATES),
      /** Built-in wording; its {{…}} names are the variables each message offers. */
      defaults: DEFAULT_TEMPLATES,
    }));
  }

  create(user: SessionUser, body: z.output<typeof s.templateSchema>) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.insert(messageTemplates).values({ ...body, companyId: CompanyContext.require().companyId, createdBy: user.userId }).returning();
      await this.audit.record({ action: 'create', entity: 'message-template', entityId: row!.id, entityRef: row!.eventKey, module: 'admin' });
      return row!;
    });
  }

  update(id: string, patch: z.output<typeof s.templatePatchSchema>, ifMatch: number | undefined) {
    return this.tx.withTx(async (tx) => {
      const [before] = await tx.select().from(messageTemplates).where(eq(messageTemplates.id, id)).for('update');
      if (!before) throw new AppError('not-found', 'Template not found.');
      if (ifMatch !== undefined && ifMatch !== before.version) throw new AppError('conflict', 'This template changed meanwhile. Reload and try again.');
      const [row] = await tx.update(messageTemplates).set({ ...patch, version: before.version + 1 }).where(eq(messageTemplates.id, id)).returning();
      await this.audit.record({ action: 'update', entity: 'message-template', entityId: id, entityRef: before.eventKey, module: 'admin', before, after: row });
      return row!;
    });
  }

  remove(id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.delete(messageTemplates).where(eq(messageTemplates.id, id)).returning();
      if (!row) throw new AppError('not-found', 'Template not found.');
      await this.audit.record({ action: 'delete', entity: 'message-template', entityId: id, entityRef: row.eventKey, module: 'admin' });
    });
  }

  preview({ subject, body, data }: z.output<typeof s.previewSchema>) {
    return { subject: renderTemplate(subject, data), body: renderTemplate(body, data) };
  }

  /** Sends the saved wording for this event, channel and language to an address the tester types. */
  async test({ eventKey, channel, language, to, data }: z.output<typeof s.testSchema>) {
    if (channel === 'email' ? !to.includes('@') : !/^\+?[0-9 ]{9,16}$/.test(to)) throw new AppError('invalid', channel === 'email' ? 'Enter an email address.' : 'Enter a phone number.');
    const ids = await this.comms.send(eventKey, { [channel === 'email' ? 'email' : 'phone']: to, language }, data, undefined, { channels: [channel] });
    if (!ids.length) throw new AppError('conflict', 'This message is switched off.');
    await this.audit.record({ action: 'create', entity: 'message', entityId: ids[0]!, entityRef: eventKey, module: 'admin', summary: `Sent a test ${channel} message` });
    return { sent: true };
  }

  messages(user: SessionUser, q: z.output<typeof s.messagesQuery>) {
    const prefixes = PREFIXES.filter(([module]) => allowed(user, module)).flatMap(([, p]) => p);
    if (!prefixes.length) throw new AppError('forbidden', "You can't see messages.");
    if (!q.partyId && !(q.entityType && q.entityId)) assertCan(user, 'settings', 'view');
    const before = q.cursor ? decodeCursor(q.cursor, z.uuid()) : undefined;
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select()
        .from(messages)
        .where(
          and(
            or(...prefixes.map((p) => like(messages.eventKey, `${p}%`))),
            q.partyId ? eq(messages.partyId, q.partyId) : undefined,
            q.entityType ? eq(messages.entityType, q.entityType) : undefined,
            q.entityId ? eq(messages.entityId, q.entityId) : undefined,
            before ? lt(messages.id, before) : undefined,
          ),
        )
        .orderBy(desc(messages.id))
        .limit(q.limit + 1);
      const key = this.config.get('PII_KEY', { infer: true });
      const page = toPage(rows, q.limit, (m) => m.id);
      return {
        ...page,
        items: page.items.map(({ companyId: _, to, body, providerRef: __, ...m }) => ({
          ...m,
          to: to && mask(decrypt(key, to)),
          body: SENSITIVE.has(m.eventKey) ? '••••' : decrypt(key, body),
        })),
      };
    });
  }

  resend(user: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const [m] = await tx.select().from(messages).where(eq(messages.id, id)).for('update');
      if (!m) throw new AppError('not-found', 'Message not found.');
      const module = PREFIXES.find(([, p]) => p.some((x) => m.eventKey.startsWith(x)))?.[0] ?? 'settings';
      assertCan(user, module, 'edit');
      if (SENSITIVE.has(m.eventKey) || m.channel === 'in-app') throw new AppError('conflict', "This message can't be sent again.");
      // A new row, so the first attempt and its delivery report stay as they were.
      const { id: _, createdAt: _c, updatedAt: _u, version: _v, status: _s, provider: _p, providerRef: _r, error: _e, sentAt: _sa, deliveredAt: _d, ...copy } = m;
      const [row] = await tx.insert(messages).values({ ...copy, createdBy: user.userId }).returning({ id: messages.id });
      await this.outbox.enqueue(tx, { type: 'comms.deliver', payload: { messageId: row!.id } });
      await this.audit.record({ action: 'create', entity: 'message', entityId: row!.id, entityRef: m.eventKey, module: 'admin', summary: `Sent a ${m.eventKey} message again` });
      return { id: row!.id };
    });
  }
}
