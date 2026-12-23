import { z } from 'zod';
import { supportChannel, workPriority, workStatus, workType } from '../database/schema/work.js';
import { DepartmentId } from '../domain/common.js';
import { pageQuerySchema } from '../shared/pagination.js';

const flag = z.stringbool().optional();
export const workQuery = pageQuerySchema.extend({
  /** Only what is assigned to me. */
  mine: flag,
  open: flag,
  type: z.enum(workType.enumValues).optional(),
  status: z.enum(workStatus.enumValues).optional(),
  team: DepartmentId.optional(),
  assigneeUserId: z.uuid().optional(),
  assigneePartyId: z.uuid().optional(),
  entityType: z.string().max(60).optional(),
  entityId: z.uuid().optional(),
});
const checklist = z.array(z.object({ id: z.string().min(1).max(40), text: z.string().trim().min(1).max(300), done: z.boolean() })).max(100);
export const createSchema = z.object({
  type: z.enum(['inspection', 'run-of-show', 'stock-count', 'delivery', 'preventive', 'generic']),
  title: z.string().trim().min(3).max(200),
  description: z.string().max(5000).default(''),
  departmentId: DepartmentId,
  assigneeUserId: z.uuid().optional(),
  assigneePartyId: z.uuid().optional(),
  dueAt: z.coerce.date().optional(),
  priority: z.enum(workPriority.enumValues).default('medium'),
  locationId: z.uuid().optional(),
  checklist: checklist.default([]),
});
export const patchSchema = z
  .object({
    assigneeUserId: z.uuid().nullable(),
    assigneePartyId: z.uuid().nullable(),
    dueAt: z.coerce.date().nullable(),
    priority: z.enum(workPriority.enumValues),
    timeSpentMinutes: z.number().int().min(0).max(100_000),
    checklist,
    photos: z.array(z.uuid()).max(50),
  })
  .partial();
export const statusSchema = z.object({ status: z.enum(workStatus.enumValues) });
export const commentSchema = z.object({ text: z.string().trim().min(1).max(4000) });

const request = { subject: z.string().trim().min(3).max(200), body: z.string().trim().min(3).max(5000) };
export const ticketSchema = z.object({
  ...request,
  channel: z.enum(supportChannel.enumValues).default('phone'),
  team: DepartmentId.default('admin'),
  priority: z.enum(workPriority.enumValues).default('medium'),
  partyId: z.uuid().optional(),
});
export const ticketsQuery = pageQuerySchema.extend({ team: DepartmentId.optional(), status: z.enum(workStatus.enumValues).optional(), partyId: z.uuid().optional() });
export const accountTicketSchema = z.object({ ...request, team: DepartmentId.default('admin') });
export const contactSchema = z
  .object({
    ...request,
    company: z.string().max(80),
    name: z.string().trim().min(2).max(120),
    email: z.email().optional(),
    phone: z.string().regex(/^\+?[0-9 ]{9,16}$/).optional(),
    team: DepartmentId.default('admin'),
  })
  .refine((v) => v.email || v.phone, 'Give an email or a phone number.');
export const replySchema = z.object({ body: z.string().trim().min(1).max(4000) });
export const ratingSchema = z.object({ rating: z.coerce.number().int().min(1).max(5), comment: z.string().trim().max(1000).optional() });
export const assignSchema = z.object({ assigneeUserId: z.uuid().nullable() });
