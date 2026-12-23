import { boolean, index, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { base, enumOf, indexes, ts } from './common.js';
import { documents } from './records.js';

export const templates = snakeCase.schema('templates');
export const templateKind = enumOf('template_kind', ['lease', 'addendum', 'notice', 'management-agreement', 'artist-contract', 'offer-letter', 'statement', 'receipt', 'deposit-settlement', 'condition-report', 'generic']);
export const signMethod = enumOf('sign_method', ['typed', 'drawn', 'otp']);

export const documentTemplates = templates.table(
  'document_templates',
  { ...base(), kind: templateKind().notNull(), name: text().notNull(), body: text().notNull(), variables: jsonb().$type<{ name: string; label?: string; required?: boolean }[]>().notNull().default([]), active: boolean().notNull().default(true) },
  (t) => [...indexes(t), unique().on(t.companyId, t.name)],
);

/** A row is a request until `signedAt` is set. */
export const signatures = templates.table(
  'signatures',
  {
    ...base(),
    documentId: uuid().notNull().references(() => documents.id),
    /** Column `party_id`, so merging parties moves it. */
    signerPartyId: uuid('party_id'),
    signerUserId: uuid(),
    signerName: text().notNull(),
    method: signMethod(),
    signedAt: ts(),
    ip: text(),
    /** sha256 of the file that was signed. */
    documentHash: text(),
    imageKey: text(),
    /** HMAC over the fields above, so an edited row is detectable. */
    hash: text(),
  },
  (t) => [...indexes(t)],
);
