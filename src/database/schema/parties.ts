import { boolean, integer, jsonb, text, unique, index, uuid } from 'drizzle-orm/pg-core';
import { base, enumOf, indexes, ts } from './common.js';
import { identity } from './identity.js';

// Kept in the `identity` schema: infra.protect_tenant_tables() already covers it (RLS).

export const PARTY_ROLES = ['tenant', 'landlord', 'buyer', 'customer', 'business-customer', 'supplier', 'contractor', 'artist', 'promoter', 'sponsor', 'vendor', 'agent', 'unit-owner'] as const;
export const CONSENT_CHANNELS = ['sms', 'email', 'whatsapp', 'phone'] as const;

export const partyKind = enumOf('party_kind', ['person', 'company']);
export const partyStatus = enumOf('party_status', ['active', 'merged', 'anonymised']);
export const partyRole = enumOf('party_role', PARTY_ROLES);
export const partyRoleStatus = enumOf('party_role_status', ['active', 'inactive']);
export const consentChannel = enumOf('consent_channel', CONSENT_CHANNELS);
export const partyAccountStatus = enumOf('party_account_status', ['invited', 'active', 'disabled']);

export const parties = identity.table(
  'parties',
  {
    ...base(),
    kind: partyKind().notNull().default('person'),
    name: text().notNull(),
    // PII: encrypted value + HMAC blind index for exact lookup and duplicate detection.
    phoneEnc: text(),
    phoneBidx: text(),
    emailEnc: text(),
    emailBidx: text(),
    nationalIdEnc: text(),
    nationalIdBidx: text(),
    tin: text(),
    language: text().notNull().default('en'),
    status: partyStatus().notNull().default('active'),
    mergedIntoId: uuid(),
    anonymisedAt: ts(),
  },
  (t) => [...indexes(t), index().on(t.companyId, t.phoneBidx), index().on(t.companyId, t.emailBidx), index().on(t.companyId, t.tin), index().on(t.companyId, t.nationalIdBidx)],
);

const partyRef = () => uuid().notNull().references(() => parties.id);

export const partyRoles = identity.table(
  'party_roles',
  { ...base(), partyId: partyRef(), role: partyRole().notNull(), status: partyRoleStatus().notNull().default('active'), details: jsonb().notNull().default({}) },
  (t) => [...indexes(t), unique().on(t.partyId, t.role), index().on(t.companyId, t.role)],
);

export const partyContacts = identity.table(
  'party_contacts',
  { ...base(), partyId: partyRef(), name: text().notNull(), title: text(), phoneEnc: text(), phoneBidx: text(), emailEnc: text(), emailBidx: text() },
  (t) => indexes(t),
);

export const partyAddresses = identity.table(
  'party_addresses',
  { ...base(), partyId: partyRef(), label: text().notNull().default('home'), line: text().notNull(), sector: text(), district: text(), isPrimary: boolean().notNull().default(false) },
  (t) => indexes(t),
);

export const consents = identity.table(
  'consents',
  { ...base(), partyId: partyRef(), channel: consentChannel().notNull(), purpose: text().notNull().default('marketing'), granted: boolean().notNull(), at: ts().notNull(), source: text().notNull() },
  (t) => [...indexes(t), unique().on(t.partyId, t.channel, t.purpose)],
);

export const partyAccounts = identity.table(
  'party_accounts',
  { ...base(), partyId: partyRef(), status: partyAccountStatus().notNull().default('invited'), invitedAt: ts(), lastSignInAt: ts(), passwordHash: text(), failedSignIns: integer().notNull().default(0), lockedUntil: ts() },
  (t) => [...indexes(t), unique().on(t.partyId)],
);

export const partySessions = identity.table(
  'party_sessions',
  { ...base(), accountId: uuid().notNull().references(() => partyAccounts.id), partyId: partyRef(), tokenHash: text().notNull().unique(), expiresAt: ts().notNull(), revokedAt: ts(), ip: text(), userAgent: text(), /** Hash of the long-lived device cookie. */ deviceHash: text() },
  (t) => indexes(t),
);

/** One row per code or invite link sent; also the source for throttling. */
export const otpCodes = identity.table(
  'otp_codes',
  {
    ...base(),
    /** Blind index of the phone or email the code went to; for invites, of the party id. */
    identifierBidx: text().notNull(),
    partyId: uuid().references(() => parties.id),
    purpose: text().notNull().default('sign-in'),
    codeHash: text().notNull(),
    expiresAt: ts().notNull(),
    attempts: integer().notNull().default(0),
    consumedAt: ts(),
    ip: text(),
  },
  (t) => [...indexes(t), index().on(t.companyId, t.identifierBidx, t.createdAt), index().on(t.companyId, t.ip, t.createdAt), index().on(t.codeHash)],
);

export const dataRequestKind = enumOf('data_request_kind', ['export', 'erasure']);
export const dataRequestStatus = enumOf('data_request_status', ['requested', 'approved', 'rejected', 'done', 'failed']);

/** A person's export or erasure request (law 058/2021): raised, decided by staff, run by a job. */
export const dataRequests = identity.table(
  'data_requests',
  {
    ...base(),
    partyId: partyRef(),
    kind: dataRequestKind().notNull(),
    status: dataRequestStatus().notNull().default('requested'),
    reason: text().notNull(),
    decidedById: uuid(),
    decidedAt: ts(),
    decisionNote: text(),
    completedAt: ts(),
    /** The export itself, encrypted with PII_KEY. */
    resultEnc: text(),
    error: text(),
  },
  (t) => [...indexes(t)],
);

/** WebAuthn credentials of party accounts; `userId` is the account id. */
export const partyPasskeys = identity.table(
  'party_passkeys',
  {
    ...base(),
    credentialId: text().notNull().unique(),
    userId: uuid().notNull(),
    userHandle: text().notNull(),
    publicKey: text().notNull(),
    algorithm: text().notNull(),
    counter: integer().notNull().default(0),
    transports: jsonb().$type<string[]>(),
    lastUsedAt: ts(),
  },
  (t) => indexes(t),
);
