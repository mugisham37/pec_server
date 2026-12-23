import { z } from 'zod';
import { templateKind } from '../database/schema/templates.js';
import { DocumentFolder } from '../domain/compliance.js';
import { pageQuerySchema } from '../shared/pagination.js';

const variable = z.object({ name: z.string().regex(/^[\w.]{1,60}$/), label: z.string().max(100).optional(), required: z.boolean().optional() });
export const templateSchema = z.object({
  kind: z.enum(templateKind.enumValues),
  name: z.string().trim().min(2).max(120),
  body: z.string().min(1).max(200_000),
  variables: z.array(variable).max(200).default([]),
  active: z.boolean().default(true),
});
export const templatePatchSchema = z
  .object({ name: z.string().trim().min(2).max(120), body: z.string().min(1).max(200_000), variables: z.array(variable).max(200), active: z.boolean() })
  .partial();
export const templatesQuery = pageQuerySchema.extend({ kind: z.enum(templateKind.enumValues).optional() });
export const renderSchema = z.object({
  data: z.record(z.string(), z.unknown()).default({}),
  name: z.string().trim().min(1).max(180).optional(),
  folder: DocumentFolder.optional(),
  link: z.object({ entityType: z.string().max(60), entityId: z.uuid() }).optional(),
});
export const requestSchema = z.object({
  documentId: z.uuid(),
  signers: z
    .array(z.object({ userId: z.uuid().optional(), partyId: z.uuid().optional(), name: z.string().trim().min(2).max(120) }).refine((s) => !!s.userId !== !!s.partyId, 'Each signer is a user or a party.'))
    .min(1)
    .max(10),
});
export const signaturesQuery = z.object({ documentId: z.uuid() });
export const signSchema = z.discriminatedUnion('method', [
  z.object({ method: z.literal('typed'), name: z.string().trim().min(2).max(120) }),
  z.object({ method: z.literal('drawn'), image: z.string().max(280_000).regex(/^data:image\/png;base64,[A-Za-z0-9+/]+=*$/) }),
  z.object({ method: z.literal('otp'), code: z.string().regex(/^\d{6}$/) }),
]);
