import { z } from 'zod';
import { pageQuerySchema } from '../shared/pagination.js';

export const profileBody = z.object({
  name: z.string().trim().min(2).max(120),
  email: z.email().max(254).nullish(),
  language: z.enum(['en', 'rw', 'fr']),
  otherPhones: z.array(z.string().trim().max(20)).max(3).optional(),
  consents: z.object({ sms: z.boolean(), email: z.boolean(), whatsapp: z.boolean(), phone: z.boolean() }).partial().optional(),
});
export const pageQuery = pageQuerySchema;
export const dataRequestBody = z.object({ kind: z.enum(['export', 'erasure']), reason: z.string().trim().min(3).max(500) });
