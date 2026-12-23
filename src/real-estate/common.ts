import { and, desc, eq, inArray, isNull, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { PgColumn } from 'drizzle-orm/pg-core';
import type { Tx } from '../database/database.module.js';
import { accounts, auditEvents, documentLinks, documents, users } from '../database/schema/index.js';
import { accountFor } from '../finance/finance.shared.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import type { SearchService } from '../shared/search/search.service.js';

export const DEPT = 'real-estate' as const;

/** Matrix + department check for a real-estate write. */
export const assertRe = (user: SessionUser, action: 'create' | 'edit' | 'delete') => assertCan(user, 'real-estate', action, { department: DEPT });

/** Commands take the record's ref or its id. */
export const byKey = (t: { id: PgColumn; ref: PgColumn }, key: string) => (z.uuid().safeParse(key).success ? eq(t.id, key) : eq(t.ref, key));

export const bump = (version: PgColumn) => sql`${version} + 1`;

/** `where id = ? [and version = ?]`: with If-Match a stale edit matches no row. */
export const current = (t: { id: PgColumn; version: PgColumn }, id: string, match?: number) => and(eq(t.id, id), match === undefined ? undefined : eq(t.version, match));

export function updated<T>(rows: T[]): T {
  if (!rows.length) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
  return rows[0]!;
}

export const searchable = (search: SearchService, tx: Tx, entityType: string, entityId: string, title: string, href: string, body?: string) =>
  search.index(tx, { entityType, entityId, title, body, href, module: 'real-estate', departmentId: DEPT });

export function activity(tx: Tx, ids: string[]) {
  if (!ids.length) return Promise.resolve([]);
  return tx
    .select({ id: auditEvents.id, at: auditEvents.at, action: auditEvents.action, summary: auditEvents.summary, entityType: auditEvents.entityType, entityId: auditEvents.entityId, actor: users.name })
    .from(auditEvents)
    .leftJoin(users, eq(users.id, auditEvents.actorId))
    .where(inArray(auditEvents.entityId, ids))
    .orderBy(desc(auditEvents.at))
    .limit(30);
}

export function linkedDocuments(tx: Tx, ids: string[]) {
  if (!ids.length) return Promise.resolve([]);
  return tx
    .selectDistinct({ id: documents.id, name: documents.name, folder: documents.folder, mime: documents.mime, locked: documents.locked, sizeBytes: documents.sizeBytes, uploadedAt: documents.uploadedAt, version: documents.docVersion })
    .from(documentLinks)
    .innerJoin(documents, eq(documents.id, documentLinks.documentId))
    .where(inArray(documentLinks.entityId, ids));
}

/** The account picked on the screen (it must be this company's and fit the method), else the method's default. */
export async function payAccount(tx: Tx, method: string | null, accountId?: string) {
  if (!accountId) return accountFor(tx, method);
  const [account] = await tx.select({ kind: accounts.kind }).from(accounts).where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)));
  const kind = method === 'momo' || method === 'airtel' ? 'momo' : method === 'cash' ? 'cash' : 'bank';
  if (account?.kind !== kind) throw new AppError('invalid', `Choose a ${kind} account for this payment.`);
  return accountId;
}
