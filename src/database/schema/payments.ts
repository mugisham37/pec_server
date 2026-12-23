import { sql } from 'drizzle-orm';
import { boolean, index, integer, jsonb, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { base, companies, enumOf, indexes, money, pk, ts } from './common.js';
import { accounts, finance } from './finance.js';

// In the finance schema so `infra.protect_tenant_tables()` covers them.
export const INTENT_PURPOSES = ['rent-invoice', 'ticket-order', 'shop-order', 'deposit', 'payout', 'refund', 'invoice', 'other', 'event-payout', 'ticket-upgrade'] as const;
export const INTENT_METHODS = ['momo', 'airtel', 'card', 'bank', 'cash', 'manual'] as const;
export const INTENT_STATUSES = ['created', 'pending', 'succeeded', 'failed', 'expired', 'cancelled'] as const;
export const intentPurpose = enumOf('payment_purpose', INTENT_PURPOSES);
export const intentMethod = enumOf('payment_intent_method', INTENT_METHODS);
export const intentStatus = enumOf('payment_intent_status', INTENT_STATUSES);
export const intentDirection = enumOf('payment_direction', ['in', 'out'] as const);
export const providerMode = enumOf('provider_mode', ['sim', 'sandbox', 'live'] as const);

export const paymentIntents = finance.table(
  'payment_intents',
  {
    ...base(),
    purpose: intentPurpose().notNull(),
    subjectType: text().notNull(),
    subjectId: uuid(),
    amount: money().notNull(),
    currency: text().notNull().default('RWF'),
    partyId: uuid(),
    method: intentMethod().notNull(),
    direction: intentDirection().notNull(),
    status: intentStatus().notNull().default('created'),
    provider: text(),
    providerRef: text(),
    accountId: uuid().references(() => accounts.id),
    expiresAt: ts(),
    metadata: jsonb().$type<IntentMetadata>().notNull().default({}),
    fee: money().notNull().default(0n),
    succeededAt: ts(),
    /** When the business record was updated. Succeeded without it = money moved that nothing claimed yet. */
    appliedAt: ts(),
    applyError: text(),
  },
  (t) => [
    ...indexes(t),
    index().on(t.companyId, t.purpose, t.subjectId),
    // One payment out per record at a time.
    uniqueIndex('payment_intents_one_out_idx').on(t.companyId, t.purpose, t.subjectId).where(sql`direction = 'out' and status in ('created', 'pending')`),
  ],
);

/** Set by the server only: never copy request bodies in wholesale. */
export type IntentMetadata = {
  phone?: string;
  email?: string;
  name?: string;
  label?: string;
  returnUrl?: string;
  redirectUrl?: string;
  reference?: string;
  channel?: 'cash' | 'bank';
  suspenseEntryId?: string;
  originalIntentId?: string;
  saveCard?: boolean;
};

export const paymentAttempts = finance.table(
  'payment_attempts',
  {
    ...base(),
    intentId: uuid().notNull().references(() => paymentIntents.id),
    provider: text().notNull(),
    providerRef: text(),
    status: intentStatus().notNull().default('pending'),
    error: text(),
  },
  (t) => indexes(t),
);

/** Raw webhooks. companyId is null when the reference matches nothing of ours. */
export const providerEvents = finance.table(
  'provider_events',
  {
    id: pk(),
    companyId: uuid().references(() => companies.id),
    provider: text().notNull(),
    dedupeKey: text().notNull(),
    signatureOk: boolean().notNull(),
    attemptId: uuid().references(() => paymentAttempts.id),
    headers: jsonb().notNull(),
    raw: text().notNull(),
    receivedAt: ts().notNull().defaultNow(),
    processedAt: ts(),
  },
  (t) => [unique().on(t.provider, t.dedupeKey), index().on(t.companyId, t.receivedAt), index().on(t.attemptId)],
);

export const refunds = finance.table(
  'refunds',
  {
    ...base(),
    intentId: uuid().notNull().references(() => paymentIntents.id),
    refundIntentId: uuid().notNull().references(() => paymentIntents.id),
    amount: money().notNull(),
    reason: text().notNull(),
    status: intentStatus().notNull().default('pending'),
  },
  (t) => indexes(t),
);

export const providerSettings = finance.table(
  'provider_settings',
  {
    ...base(),
    capability: text().$type<'mobile-money' | 'card' | 'fiscal' | 'tin' | 'sms' | 'email' | 'whatsapp'>().notNull(),
    provider: text().notNull(),
    mode: providerMode().notNull().default('sim'),
    /** AES-GCM sealed JSON. Write-only over the API. */
    credentials: text(),
    enabled: boolean().notNull().default(true),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.capability, t.provider)],
);

export const providerCalls = finance.table(
  'provider_calls',
  { ...base(), provider: text().notNull(), operation: text().notNull(), ok: boolean().notNull(), ms: integer().notNull(), error: text(), reference: text() },
  (t) => indexes(t),
);

/** A party's saved way to pay or be paid. `secret` (phone, bank account or card token) is sealed with PII_KEY. */
export const paymentMethods = finance.table(
  'payment_methods',
  {
    ...base(),
    /** Column `party_id`, so merging parties moves it. */
    partyId: uuid().notNull(),
    kind: text().$type<'momo' | 'airtel' | 'bank' | 'card'>().notNull(),
    label: text().notNull().default(''),
    secret: text().notNull(),
    /** For display: last digits only. */
    last4: text().notNull(),
    bank: text(),
    isDefault: boolean().notNull().default(false),
  },
  (t) => indexes(t),
);
