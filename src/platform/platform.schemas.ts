import { z } from 'zod';
import { pageQuerySchema } from '../shared/pagination.js';
import { email, fullName, pageQuery, uuid } from '../identity/identity.schemas.js';

export const createCompanySchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().regex(/^[a-z0-9]+(-[a-z0-9]+)*$/).max(60),
  tin: z.string().regex(/^\d{9}$/),
  owner: z.object({ name: fullName, email }),
});
export const companiesQuery = pageQuerySchema.extend({ q: z.string().trim().max(100).optional(), status: z.enum(['active', 'suspended', 'archived']).optional() });
export const companyStatusSchema = z.object({ status: z.enum(['active', 'suspended', 'archived']), reason: z.string().trim().min(5).max(500) });
export const platformUserSchema = z.object({ name: fullName, email, role: z.enum(['platform-owner', 'platform-support']) });
export const platformStatusSchema = z.object({ status: z.enum(['active', 'suspended']) });
export const impersonateSchema = z.object({
  companyId: uuid,
  /** Defaults to the company's CEO. Must be a CEO or system admin. */
  userId: uuid.optional(),
  reason: z.string().trim().min(10, 'Say why (at least 10 characters)').max(500),
  readOnly: z.boolean().default(true),
});
export const reasonSchema = z.object({ reason: z.string().trim().min(5).max(500) });
export const platformUsersQuery = pageQuerySchema.extend({ q: z.string().trim().max(100).optional(), status: z.enum(['active', 'invited', 'suspended']).optional() });
