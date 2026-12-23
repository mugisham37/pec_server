import { z } from 'zod';
import { DocumentFolder } from '../domain/compliance.js';
import { AuditAction } from '../domain/people.js';
import { pageQuerySchema } from '../shared/pagination.js';

const day = z.iso.date();
const ids = z.array(z.uuid()).min(1).max(100);
const link = z.object({ entityType: z.string().min(1).max(40), entityId: z.uuid() });
const fileName = z.string().trim().min(1).max(200).regex(/^[^/\\\u0000-\u001f]+$/, 'must not contain / or control characters');

export const presignSchema = z.object({ mime: z.string().max(120), sizeBytes: z.number().int().positive() });
export const uploadSchema = z.object({
  uploadKey: z.string().max(300),
  name: fileName,
  folder: DocumentFolder,
  confidential: z.boolean().default(false),
  tags: z.array(z.string().trim().min(1).max(40)).max(20).optional(),
  link: link.optional(),
});
export const versionSchema = z.object({ uploadKey: z.string().max(300) });
export const moveSchema = z.object({ ids, folder: DocumentFolder });
export const idsSchema = z.object({ ids });
export const linkSchema = z.object({ link: link.nullable() });
export const documentsQuery = pageQuerySchema.extend({
  folder: DocumentFolder.optional(),
  tag: z.string().max(40).optional(),
  smart: z.enum(['recent', 'expiring']).optional(),
  q: z.string().trim().max(100).optional(),
  entityType: z.string().max(40).optional(),
  entityId: z.uuid().optional(),
});

const notificationIds = z.array(z.uuid()).min(1).max(500);
export const snoozeSchema = z.object({ ids: notificationIds, until: z.iso.datetime().optional() });
export const doneSchema = z.object({ ids: notificationIds, done: z.boolean() });

/** `a,b` in a query string, or an array in a body. */
const csv = <T extends z.ZodType>(item: T) => z.preprocess((v) => (typeof v === 'string' ? v.split(',').filter(Boolean) : v), z.array(item).max(30)).optional();

export const auditFilter = z.object({
  from: day.optional(),
  to: day.optional(),
  group: csv(z.enum(['finance', 'real-estate', 'events', 'ecommerce', 'tax', 'operations', 'admin', 'people', 'security', 'settings'])),
  actorId: csv(z.union([z.uuid(), z.literal('system')])),
  entityType: z.string().max(40).optional(),
  entityId: z.string().max(64).optional(),
  action: csv(AuditAction),
  risk: csv(z.enum(['high', 'medium', 'low'])),
  q: z.string().trim().max(100).optional(),
});
export const auditQuery = pageQuerySchema.extend(auditFilter.shape);
export const auditExportSchema = z.object({ label: z.string().trim().max(100).default('all'), filter: auditFilter.default({}), ids: z.array(z.uuid()).max(5000).optional() });
