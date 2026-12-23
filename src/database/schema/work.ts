import { boolean, index, integer, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { base, departmentEnum, enumOf, indexes, ts } from './common.js';
import { users } from './identity.js';

export const work = snakeCase.schema('work');
export const workType = enumOf('work_type', ['maintenance', 'inspection', 'event-task', 'run-of-show', 'stock-count', 'delivery', 'support', 'preventive', 'generic']);
export const workStatus = enumOf('work_status', ['open', 'assigned', 'in-progress', 'blocked', 'done', 'cancelled']);
export const workPriority = enumOf('work_priority', ['low', 'medium', 'high', 'urgent']);
export const supportChannel = enumOf('support_channel', ['web', 'account', 'email', 'phone', 'whatsapp', 'walk-in']);

export const workItems = work.table(
  'work_items',
  {
    ...base(),
    type: workType().notNull(),
    title: text().notNull(),
    description: text().notNull().default(''),
    /** Who may see it beyond the assignee and creator; null = the CEO only. */
    departmentId: departmentEnum(),
    assigneeUserId: uuid().references(() => users.id),
    /** A contractor or other outside person. */
    assigneePartyId: uuid('party_id'),
    dueAt: ts(),
    slaDueAt: ts(),
    status: workStatus().notNull().default('open'),
    priority: workPriority().notNull().default('medium'),
    locationId: uuid(),
    checklist: jsonb().$type<{ id: string; text: string; done: boolean }[]>().notNull().default([]),
    /** Document ids. */
    photos: uuid().array().notNull().default([]),
    timeSpentMinutes: integer().notNull().default(0),
    entityType: text(),
    entityId: uuid(),
    completedAt: ts(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.entityType, t.entityId), index().on(t.companyId, t.assigneeUserId, t.status)],
);

/** Status, team (department) and SLA live on the work item, so they exist once. */
export const supportTickets = work.table(
  'support_tickets',
  {
    ...base(),
    ref: text().notNull(),
    workItemId: uuid().notNull().references(() => workItems.id),
    partyId: uuid(),
    subject: text().notNull(),
    body: text().notNull(),
    channel: supportChannel().notNull(),
    contactName: text(),
    /** Encrypted with PII_KEY. */
    contactEmail: text(),
    contactPhone: text(),
    /** The requester's score after closing, 1 to 5. */
    rating: integer(),
    ratingComment: text(),
    ratedAt: ts(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

/** The conversation on a support ticket: what staff sent and what the requester wrote back. */
export const supportReplies = work.table(
  'support_replies',
  { ...base(), ticketId: uuid().notNull().references(() => supportTickets.id), fromStaff: boolean().notNull(), userId: uuid(), partyId: uuid(), body: text().notNull() },
  (t) => [...indexes(t)],
);

/** One secret calendar-feed link per user; only the hash is stored. */
export const calendarFeeds = work.table(
  'calendar_feeds',
  { ...base(), userId: uuid().notNull().references(() => users.id), tokenHash: text().notNull().unique() },
  (t) => [...indexes(t), unique().on(t.userId)],
);
