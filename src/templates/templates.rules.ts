import type { DocumentFolder } from '../domain/compliance.js';
import { canonicalJson } from '../domain/audit.js';
import { hmac } from '../shared/auth/secrets.js';
import { escapeHtml, renderTemplate, type TemplateData } from '../shared/template.js';
import type { z } from 'zod';

type Variable = { name: string; required?: boolean };

export const missingVariables = (variables: Variable[], data: TemplateData) =>
  // Zero prints but is falsy; a list is truthy but doesn't print: either one counts as given.
  variables.filter((v) => v.required && !renderTemplate(`{{#if ${v.name}}}1{{/if}}{{${v.name}}}`, data)).map((v) => v.name);

/** shortcut: the document is stored as HTML (no PDF renderer is installed); print-to-PDF in the browser until one is. */
export const renderHtml = (title: string, body: string, data: TemplateData) =>
  `<!doctype html><html><head><meta charset="utf-8"><title>${escapeHtml(title)}</title></head><body>${renderTemplate(body, data, escapeHtml)}</body></html>`;

export const FOLDER_OF: Record<string, z.infer<typeof DocumentFolder>> = {
  lease: 'contracts',
  addendum: 'contracts',
  notice: 'property',
  'management-agreement': 'contracts',
  'artist-contract': 'events',
  'offer-letter': 'hr',
  statement: 'company',
  receipt: 'receipts',
  'deposit-settlement': 'property',
  'condition-report': 'property',
  generic: 'company',
};

export type Signed = { documentId: string; signerPartyId: string | null; signerUserId: string | null; signerName: string; method: string | null; signedAt: Date | null; ip: string | null; documentHash: string | null; imageKey: string | null };

export const signatureHash = (key: string, s: Signed) =>
  hmac(
    key,
    canonicalJson([s.documentId, s.signerPartyId, s.signerUserId, s.signerName, s.method, s.signedAt?.toISOString() ?? null, s.ip, s.documentHash, s.imageKey]),
  );
