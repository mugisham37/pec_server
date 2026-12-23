import { boolean, index, integer, text, uuid } from 'drizzle-orm/pg-core';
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
