import { bigint, boolean, index, integer, jsonb, primaryKey, text, uuid } from 'drizzle-orm/pg-core';
import { enumOf, companies, pk, platform, stamps, ts } from './common.js';

export { companies, platform };
export const platformRole = enumOf('platform_role', ['platform-owner', 'platform-support']);

export const platformUsers = platform.table('platform_users', {
  id: pk(),
  email: text().notNull().unique(),
  name: text().notNull(),
  role: platformRole().notNull(),
  passwordHash: text(),
  totpSecretEnc: text(),
  totpPendingSecretEnc: text(),
  totpConfirmedAt: ts(),
  totpLastStep: integer(),
  backupCodeHashes: text().array().notNull().default([]),
  status: text().notNull().default('active'),
  lastLoginAt: ts(),
  ...stamps(),
});

/** Platform sessions; company users' sessions live in identity.sessions. */
export const platformSessions = platform.table(
  'sessions',
  {
    tokenHash: text().primaryKey(),
    platformUserId: uuid().notNull().references(() => platformUsers.id, { onDelete: 'cascade' }),
    mfa: text(),
    ip: text(),
    device: text(),
    createdAt: ts().notNull(),
    lastSeenAt: ts().notNull(),
    expiresAt: ts().notNull(),
  },
  (t) => [index().on(t.platformUserId)],
);

export const impersonations = platform.table(
  'impersonations',
  {
    id: pk(),
    platformUserId: uuid().notNull().references(() => platformUsers.id),
    companyId: uuid().notNull().references(() => companies.id),
    /** The company admin being impersonated. */
    targetUserId: uuid().notNull(),
    reason: text().notNull(),
    readOnly: boolean().notNull().default(true),
    startedAt: ts().notNull().defaultNow(),
    endedAt: ts(),
    ...stamps(),
  },
  (t) => [index().on(t.platformUserId), index().on(t.companyId, t.startedAt)],
);

/** Per-company module switches; no row means enabled. */
export const companyFeatures = platform.table(
  'company_features',
  { companyId: uuid().notNull().references(() => companies.id), feature: text().notNull(), enabled: boolean().notNull(), updatedAt: ts().notNull().defaultNow() },
  (t) => [primaryKey({ columns: [t.companyId, t.feature] })],
);

/** Append-only (trigger in the migration), one hash chain for the whole platform. */
export const platformAuditEvents = platform.table('audit_events', {
  seq: bigint({ mode: 'number' }).primaryKey(),
  at: ts().notNull(),
  actorId: uuid().notNull(),
  action: text().notNull(),
  entity: text().notNull(),
  entityId: text().notNull(),
  companyId: uuid().references(() => companies.id),
  summary: text().notNull(),
  reason: text(),
  detail: jsonb(),
  prevHash: text().notNull(),
  hash: text().notNull(),
});

export const announcements = platform.table('announcements', {
  id: pk(),
  message: text().notNull(),
  level: text().notNull().default('info'),
  /** Where the banner shows: console, site, account. */
  surfaces: text().array().notNull(),
  startsAt: ts().notNull().defaultNow(),
  endsAt: ts(),
  removedAt: ts(),
  ...stamps(),
});
