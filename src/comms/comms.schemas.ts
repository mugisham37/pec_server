import { z } from 'zod';
import { pageQuerySchema } from '../shared/pagination.js';
import { CHANNELS, LANGUAGES } from './comms.rules.js';

export const templateSchema = z.object({
  eventKey: z.string().regex(/^[a-z][a-z0-9.-]{1,60}$/),
  channel: z.enum(CHANNELS),
  language: z.enum(LANGUAGES).default('en'),
  subject: z.string().max(200).default(''),
  body: z.string().min(1).max(5000),
  active: z.boolean().default(true),
});
export const templatePatchSchema = z.object({ subject: z.string().max(200), body: z.string().min(1).max(5000), active: z.boolean() }).partial();
export const previewSchema = z.object({ subject: z.string().max(200).default(''), body: z.string().max(5000), data: z.record(z.string(), z.unknown()).default({}) });
export const messagesQuery = pageQuerySchema.extend({ partyId: z.uuid().optional(), entityType: z.string().max(60).optional(), entityId: z.uuid().optional() });
export const preferenceSchema = z
  .object({ partyId: z.uuid().optional(), userId: z.uuid().optional(), channel: z.enum(CHANNELS), optOut: z.boolean() })
  .refine((v) => !!v.partyId !== !!v.userId, 'Give a partyId or a userId.');
export const testSchema = z.object({
  eventKey: z.string().regex(/^[a-z][a-z0-9.-]{1,60}$/),
  channel: z.enum(['sms', 'email', 'whatsapp']),
  language: z.enum(LANGUAGES).default('en'),
  to: z.string().trim().min(5).max(254),
  data: z.record(z.string(), z.string().max(200)).default({}),
});
