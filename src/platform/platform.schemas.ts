import { z } from 'zod';
import { FEATURES } from '../shared/features.js';
import { SURFACES } from './announcements.service.js';
import { pageQuerySchema } from '../shared/pagination.js';
import { email, fullName, pageQuery, uuid } from '../identity/identity.schemas.js';

export const createCompanySchema = z.object({
  name: z.string().trim().min(2).max(120),
  slug: z.string().trim().toLowerCase().max(60).regex(/^[a-z0-9]+(-[a-z0-9]+)*$/, 'Use letters, numbers and hyphens only, e.g. pec-rwanda.'),
  tin: z.string().trim().regex(/^\d{9}$/, 'The TIN is exactly 9 digits.'),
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
export const modulesSchema = z.object({ modules: z.array(z.enum(FEATURES)), plan: z.enum(['standard', 'trial', 'enterprise']).optional() });
export const platformRoleSchema = z.object({ role: z.enum(['platform-owner', 'platform-support']) });
export const platformAuditQuery = pageQuerySchema.extend({ companyId: uuid.optional() });
const day = /^\d{4}-\d{2}-\d{2}$/;
/** A date means that whole day in Kigali. */
const instant = (time: string) => z.string().transform((s) => new Date(day.test(s) ? `${s}T${time}+02:00` : s)).refine((d) => !Number.isNaN(d.getTime()), 'Not a date.');
export const announcementSchema = z
  .object({
    message: z.string().trim().min(3).max(500),
    level: z.enum(['info', 'warning']).default('info'),
    surfaces: z.array(z.enum(SURFACES)).min(1).default([...SURFACES]),
    startsAt: instant('00:00:00').optional(),
    endsAt: instant('23:59:59').optional(),
  })
  .refine((a) => !a.endsAt || a.endsAt > (a.startsAt ?? new Date()), { path: ['endsAt'], message: 'Ends before it starts.' });
export const announcementQuery = z.object({ surface: z.enum(SURFACES).default('site') });
export const billingSettingsSchema = z.object({ enabled: z.boolean(), billingCompanyId: uuid.nullable(), graceDays: z.coerce.number().int().min(0).max(90) });
export const billingPlanSchema = z.object({ code: z.enum(['standard', 'trial', 'enterprise']), name: z.string().trim().min(2).max(60), monthly: z.coerce.number().int().min(0).max(1_000_000_000), active: z.boolean() });
export const billingRequestSchema = z.object({ method: z.enum(['momo', 'airtel']), phone: z.string().trim().regex(/^\+?[0-9 ]{9,16}$/, 'Enter a phone number.') });
