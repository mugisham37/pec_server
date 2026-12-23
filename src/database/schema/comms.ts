import { boolean, index, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { base, enumOf, indexes, ts } from './common.js';

export const comms = snakeCase.schema('comms');
export const commsChannel = enumOf('comms_channel', ['sms', 'email', 'whatsapp', 'in-app']);
export const commsLanguage = enumOf('comms_language', ['en', 'rw', 'fr']);
export const messageStatus = enumOf('message_status', ['queued', 'sent', 'delivered', 'failed']);

export const messageTemplates = comms.table(
  'message_templates',
  { ...base(), eventKey: text().notNull(), channel: commsChannel().notNull(), language: commsLanguage().notNull().default('en'), subject: text().notNull().default(''), body: text().notNull(), active: boolean().notNull().default(true) },
  (t) => [...indexes(t), unique().on(t.companyId, t.eventKey, t.channel, t.language)],
);

export const messages = comms.table(
  'messages',
  {
    ...base(),
    partyId: uuid(),
    userId: uuid(),
    eventKey: text().notNull(),
    channel: commsChannel().notNull(),
    language: commsLanguage().notNull().default('en'),
    /** Address and body are encrypted with PII_KEY: bodies carry links and one-time codes. */
    to: text(),
    subject: text().notNull().default(''),
    body: text().notNull(),
    status: messageStatus().notNull().default('queued'),
    provider: text(),
    providerRef: text(),
    error: text(),
    entityType: text(),
    entityId: uuid(),
    sentAt: ts(),
    deliveredAt: ts(),
  },
  (t) => [...indexes(t), index().on(t.companyId, t.entityType, t.entityId), index().on(t.providerRef)],
);

export const commPreferences = comms.table(
  'comm_preferences',
  { ...base(), partyId: uuid(), userId: uuid(), channel: commsChannel().notNull(), optOut: boolean().notNull().default(true) },
  (t) => [...indexes(t), unique().on(t.companyId, t.partyId, t.channel), unique().on(t.companyId, t.userId, t.channel)],
);
