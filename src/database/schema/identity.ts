import { sql } from 'drizzle-orm';
import { boolean, date, index, integer, jsonb, snakeCase, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { User } from '../../domain/people.js';
import { UserPreferences } from '../../domain/settings.js';
import { enumOf, base, departmentEnum, indexes, money, roleEnum, ts } from './common.js';

export const identity = snakeCase.schema('identity');
export const userStatus = enumOf('user_status', User.shape.status.options);
export const digest = enumOf('digest', UserPreferences.shape.digest.options);
export const accessRequestStatus = enumOf('access_request_status', ['pending', 'approved', 'rejected']);

export const users = identity.table(
  'users',
  {
    ...base(),
    slug: text().notNull(),
    name: text().notNull(),
    email: text().notNull(),
    phoneEnc: text(),
    /** HMAC blind index for exact lookup of the encrypted phone. */
    phoneBidx: text(),
    role: roleEnum().notNull(),
    departmentId: departmentEnum(),
    title: text().notNull().default(''),
    status: userStatus().notNull().default('invited'),
    managerId: uuid(),
    approvalLimit: money(),
    accessEndsAt: date(),
    lastLoginAt: ts(),
    invitedAt: ts(),
    /** Pending invite withdrawn; kept so it can be restored. */
    revokedAt: ts(),
    passwordHash: text(),
    failedLogins: integer().notNull().default(0),
    lockedUntil: ts(),
  },
  // Sign-in is by email alone, so it is unique across companies.
  (t) => [...indexes(t), uniqueIndex('users_email_lower_idx').on(sql`lower(${t.email})`), unique().on(t.companyId, t.slug)],
);
const userRef = () => uuid().references(() => users.id, { onDelete: 'cascade' });

export const roles = identity.table(
  'roles',
  {
    ...base(),
    slug: roleEnum().notNull(),
    name: text().notNull(),
    description: text().notNull().default(''),
    /** null = unlimited, 0 = cannot approve. */
    approvalLimit: money(),
    system: boolean().notNull().default(true),
    /** Changed S55 cells only (RoleGrants). */
    grants: jsonb().notNull().default({}),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug)],
);

export const roleVersions = identity.table(
  'role_versions',
  { ...base(), roleId: uuid().notNull().references(() => roles.id), roleVersion: integer().notNull(), grants: jsonb().notNull(), approvalLimit: money(), note: text() },
  (t) => [...indexes(t), unique().on(t.roleId, t.roleVersion)],
);

export const sessions = identity.table(
  'sessions',
  {
    ...base(),
    userId: userRef().notNull(),
    tokenHash: text().notNull().unique(),
    device: text(),
    browser: text(),
    os: text(),
    place: text(),
    ip: text(),
    lastSeenAt: ts().notNull().defaultNow(),
    expiresAt: ts().notNull(),
    revokedAt: ts(),
  },
  (t) => indexes(t),
);

export const loginEvents = identity.table(
  'login_events',
  { ...base(), userId: userRef().notNull(), at: ts().notNull().defaultNow(), ip: text(), device: text(), success: boolean().notNull() },
  (t) => [...indexes(t), index().on(t.userId, t.at)],
);

export const delegations = identity.table(
  'delegations',
  { ...base(), fromId: userRef().notNull(), toId: userRef().notNull(), start: date().notNull(), end: date().notNull() },
  (t) => indexes(t),
);

export const accessRequests = identity.table(
  'access_requests',
  { ...base(), userId: userRef().notNull(), module: text().notNull(), message: text(), status: accessRequestStatus().notNull().default('pending'), decidedById: uuid(), decidedAt: ts() },
  (t) => indexes(t),
);

export const userPreferences = identity.table(
  'user_preferences',
  { ...base(), userId: userRef().notNull().unique(), digest: digest().notNull().default('daily'), quietHours: jsonb(), display: jsonb().notNull(), outOfOffice: jsonb(), passwordChangedAt: ts() },
  (t) => indexes(t),
);

export const drafts = identity.table(
  'drafts',
  { ...base(), userId: userRef().notNull(), kind: text().notNull(), key: text().notNull(), value: jsonb().notNull() },
  (t) => [...indexes(t), unique().on(t.userId, t.kind, t.key)],
);

export const reportStates = identity.table(
  'report_states',
  { ...base(), userId: userRef().notNull(), report: text().notNull(), favourite: boolean().notNull().default(false), schedule: jsonb(), state: jsonb() },
  (t) => [...indexes(t), unique().on(t.userId, t.report)],
);
