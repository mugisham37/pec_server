import type { IdempotencyModuleOptions } from '@nestjs/idempotency';
import type { SessionUser } from '../auth/session-user.js';

/** `@Idempotent()`: requires `Idempotency-Key`; same key + same request replays, a different request is 409. */
export { Idempotent } from '@nestjs/idempotency';

export const idempotencyOptions: IdempotencyModuleOptions = {
  required: true,
  ttl: '24h',
  // AccessGuard sets sessionUser before interceptors run.
  scope: ({ sessionUser }: { sessionUser?: SessionUser }) => (sessionUser ? `${sessionUser.companyId}:${sessionUser.userId}` : 'public'),
};
