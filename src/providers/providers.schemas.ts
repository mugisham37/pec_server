import { z } from 'zod';
import { PROVIDERS } from './provider.types.js';

const companyId = z.uuid();
export const providersQuery = z.object({ companyId });
export const upsertProviderSchema = z.object({
  companyId,
  capability: z.enum(['mobile-money', 'card', 'fiscal', 'tin', 'sms', 'email', 'whatsapp']),
  provider: z.enum(PROVIDERS),
  mode: z.enum(['sim', 'sandbox', 'live']),
  enabled: z.boolean().default(true),
  /** Write-only. Omit to keep what is stored. */
  credentials: z.record(z.string().max(60), z.string().max(4000)).optional(),
});
export const testProviderSchema = z.object({ companyId, capability: upsertProviderSchema.shape.capability, provider: z.enum(PROVIDERS) });
export const callsQuery = z.object({ companyId, provider: z.enum(PROVIDERS).optional(), limit: z.coerce.number().int().min(1).max(200).default(50) });
