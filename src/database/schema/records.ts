import { bigint, boolean, index, integer, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { DocumentFolder } from '../../domain/compliance.js';
import { AuditAction, NotificationType } from '../../domain/people.js';
import { enumOf, base, indexes, ts, companies } from './common.js';
import { users } from './identity.js';

export const records = snakeCase.schema('records');
export const documentFolder = enumOf('document_folder', DocumentFolder.options);
export const notificationType = enumOf('notification_type', NotificationType.options);
export const auditAction = enumOf('audit_action', AuditAction.options);
export const auditRiskLevel = enumOf('audit_risk', ['high', 'medium', 'low']);

export const documents = records.table(
  'documents',
  {
    ...base(),
    name: text().notNull(),
    folder: documentFolder().notNull(),
    mime: text().notNull(),
    sizeBytes: integer().notNull(),
    docVersion: integer().notNull().default(1),
    uploaderId: uuid().notNull().references(() => users.id),
    uploadedAt: ts().notNull().defaultNow(),
    locked: boolean().notNull().default(false),
    confidential: boolean().notNull().default(false),
    tags: text().array(),
    storageKey: text().notNull(),
    /** Soft delete, so a delete can be undone. */
    deletedAt: ts(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.folder, t.name, t.docVersion)],
);

export const documentLinks = records.table(
  'document_links',
  { ...base(), documentId: uuid().notNull().references(() => documents.id, { onDelete: 'cascade' }), entityType: text().notNull(), entityId: uuid().notNull() },
  (t) => [...indexes(t), unique().on(t.documentId, t.entityType, t.entityId), index().on(t.companyId, t.entityType, t.entityId)],
);

export const notifications = records.table(
  'notifications',
  { ...base(), userId: uuid().notNull().references(() => users.id), type: notificationType().notNull(), module: text().notNull(), title: text().notNull(), body: text().notNull(), href: text().notNull(), readAt: ts(), snoozedUntil: ts(), doneAt: ts() },
  (t) => [...indexes(t), index().on(t.userId, t.doneAt, t.createdAt)],
);

export const notificationPrefs = records.table(
  'notification_prefs',
  { ...base(), userId: uuid().notNull().references(() => users.id, { onDelete: 'cascade' }), event: text().notNull(), inApp: boolean().notNull(), email: boolean().notNull(), sms: boolean().notNull() },
  (t) => [...indexes(t), unique().on(t.userId, t.event)],
);

export const comments = records.table(
  'comments',
  { ...base(), entityType: text().notNull(), entityId: uuid().notNull(), authorId: uuid().notNull().references(() => users.id), text: text().notNull() },
  (t) => [...indexes(t), index().on(t.companyId, t.entityType, t.entityId)],
);

/**
 * Audit events waiting to be chained. Requests only insert; `AuditService.drain` (worker, or a reader)
 * moves them into `audit_events` in id order, so request transactions never wait on the chain lock.
 */
export const auditQueue = records.table(
  'audit_queue',
  { id: bigint({ mode: 'number' }).primaryKey().generatedAlwaysAsIdentity(), companyId: uuid().notNull().references(() => companies.id), event: jsonb().notNull() },
  (t) => [index().on(t.companyId, t.id)],
);

/** Append-only (trigger), hash chained per company. shortcut: not partitioned, partition by month before it grows large. */
export const auditEvents = records.table(
  'audit_events',
  {
    ...base(),
    /** A user id, or null for system jobs. */
    actorId: uuid(),
    action: auditAction().notNull(),
    entityType: text().notNull(),
    entityId: text().notNull(),
    entityRef: text().notNull(),
    summary: text().notNull(),
    diff: jsonb(),
    before: jsonb(),
    after: jsonb(),
    reason: text(),
    at: ts().notNull().defaultNow(),
    ip: text(),
    module: text().notNull(),
    risk: auditRiskLevel().notNull(),
    device: text(),
    city: text(),
    sessionId: uuid(),
    onBehalfOfId: uuid(),
    affects: uuid().array(),
    seq: bigint({ mode: 'number' }).notNull(),
    prevHash: text().notNull(),
    hash: text().notNull(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.seq), index().on(t.companyId, t.entityType, t.entityId), index().on(t.companyId, t.at)],
);
