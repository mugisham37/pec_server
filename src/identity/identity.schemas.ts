import { z } from 'zod';
import { DepartmentId } from '../domain/common.js';
import { MODULES, LEVELS } from '../domain/permissions.js';
import { RoleSlug } from '../domain/people.js';
import { pageQuerySchema } from '../shared/pagination.js';

export const uuid = z.uuid();
export const pageQuery = pageQuerySchema.pick({ cursor: true, limit: true });
export type PageQueryIn = z.infer<typeof pageQuery>;

export const email = z.string().trim().toLowerCase().pipe(z.email().max(254));
export const password = z
  .string()
  .min(12, 'Use at least 12 characters')
  .max(200)
  .refine((p) => /[a-z]/.test(p) && /[A-Z]/.test(p) && /\d/.test(p), 'Use upper and lower case letters and a number');
export const phone = z.string().trim().regex(/^\+250 ?7\d{2} ?\d{3} ?\d{3}$/, 'Phone must be +250 7XX XXX XXX');
export const fullName = z
  .string()
  .trim()
  .max(120)
  .transform((s) => s.replace(/\s+/g, ' '))
  .refine((s) => s.includes(' '), 'Enter your first and last name');
export const date = z.iso.date();
export const money = z
  .string()
  .regex(/^\d{1,15}$/)
  .transform(Number);
export const token = z.string().min(20).max(100);

/* auth */
export const signInSchema = z.object({ email, password: z.string().min(1).max(200), next: z.string().max(500).optional() });
export const verifySchema = z.object({ code: z.string().trim().min(6).max(64), backup: z.boolean().default(false), trust: z.boolean().default(false), next: z.string().max(500).optional() });
export const forgotSchema = z.object({ email });
export const resetSchema = z.object({ token, password });
export const acceptInviteSchema = z.object({ name: fullName.optional(), phone: phone.optional(), password });

/* me */
export const updateMeSchema = z.strictObject({ name: fullName.optional(), phone: phone.optional(), title: z.string().trim().max(120).optional() });
export const changePasswordSchema = z.object({ current: z.string().min(1).max(200), next: password });
export const codeSchema = z.object({ code: z.string().trim().length(6) });
export const backupCodesSchema = z.object({ otp: z.string().trim().length(6), regenerate: z.boolean().default(false) });
export const displaySchema = z.object({
  language: z.enum(['en', 'fr', 'rw']),
  startPage: z.string().startsWith('/').max(100),
  density: z.enum(['comfortable', 'compact']),
  reduceMotion: z.boolean(),
});
const hhmm = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/);
const channels = z.object({ inApp: z.boolean(), email: z.boolean(), sms: z.boolean() });
export const notificationPrefsSchema = z.object({
  notifications: z.partialRecord(z.enum(['approval', 'payment', 'overdue', 'deadline', 'mention', 'stock', 'reminder', 'security']), channels),
  digest: z.enum(['off', 'daily', 'weekly']),
  quietHours: z
    .object({ from: hhmm, to: hhmm })
    .refine((q) => q.from !== q.to, 'Quiet hours need different start and end times')
    .nullish(),
});
export const outOfOfficeSchema = z
  .object({ from: date, to: date, delegateId: uuid, notifyRequesters: z.boolean(), message: z.string().max(500).optional() })
  .refine((v) => v.to >= v.from, { message: 'End date must be after start', path: ['to'] });
export const inboxQuery = pageQuery.extend({ tab: z.enum(['inbox', 'unread', 'done']).default('inbox') });
export const readSchema = z.object({ ids: z.array(uuid).min(1).max(500).optional() });
export const unreadSchema = z.object({ ids: z.array(uuid).min(1).max(500) });
export const delegatesQuery = z.object({ on: date.optional() });

/* users and roles */
export const usersQuery = pageQuery.extend({
  sort: pageQuerySchema.shape.sort,
  /** Comma separated; department `all` means company-wide (no department). */
  role: z.string().transform((v) => v.split(',')).pipe(z.array(RoleSlug)).optional(),
  department: z.string().transform((v) => v.split(',')).pipe(z.array(z.union([DepartmentId, z.literal('all')]))).optional(),
  status: z.enum(['active', 'invited', 'suspended']).optional(),
  q: z.string().trim().max(100).optional(),
  slug: z.string().max(100).optional(),
});
const memberFields = {
  role: RoleSlug,
  department: DepartmentId.optional(),
  managerId: uuid.nullish(),
  approvalLimit: money.nullish(),
  accessEndsAt: date.nullish(),
};
export const inviteSchema = z.object({ name: fullName, email, phone: phone.optional(), ...memberFields });
export const updateUserSchema = z.object(memberFields).partial();
export const statusSchema = z.object({ status: z.enum(['active', 'suspended']) });
const grant = z.object({
  level: z.enum(LEVELS),
  scope: z.enum(['department', 'own']).optional(),
  approve: z.boolean().optional(),
  export: z.boolean().optional(),
  delete: z.boolean().optional(),
  checkIn: z.boolean().optional(),
  sell: z.boolean().optional(),
});
export const grantsSchema = z.object({
  /** The full set of saved cells: a role left out goes back to the default matrix. */
  grants: z.partialRecord(RoleSlug, z.partialRecord(z.enum(MODULES), grant)),
  summary: z.string().trim().min(1).max(500),
  /** Role versions the screen read; a stale one is a 409. */
  versions: z.partialRecord(RoleSlug, z.number().int().positive()).optional(),
});
export const limitSchema = z.object({ approvalLimit: money.nullable() });
export const roleParam = RoleSlug;
export const moduleParam = z.enum(MODULES);
export const accessRequestSchema = z.object({ message: z.string().trim().min(1).max(1000) });

/* UI state */
export const slug = z.string().regex(/^[\w-]{1,64}$/);
export const draftSchema = z.object({
  value: z.json().refine((v) => JSON.stringify(v).length <= 64 * 1024, 'Draft is larger than 64 KB'),
});
export const scheduleSchema = z.object({
  slug,
  frequency: z.enum(['daily', 'weekly', 'monthly']),
  day: z.string().max(10).default(''),
  time: hhmm,
  recipients: z.array(z.string().min(1).max(254)).min(1, 'Add at least one recipient').max(20),
  format: z.enum(['pdf', 'xlsx', 'csv']),
});
export const scheduleActiveSchema = z.object({ active: z.boolean() });
export const reportExportSchema = z.object({ name: z.string().trim().min(1).max(200), sizeBytes: z.number().int().nonnegative() });
