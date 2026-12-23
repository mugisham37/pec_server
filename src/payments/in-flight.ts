import { and, eq } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { paymentIntents } from '../database/schema/payments.js';
import { AppError } from '../shared/errors.js';

/** Paying by hand while a provider payout is on its way would pay twice. */
export async function assertNoPayoutInFlight(tx: Tx, subjectId: string) {
  const [open] = await tx
    .select({ id: paymentIntents.id })
    .from(paymentIntents)
    .where(and(eq(paymentIntents.subjectId, subjectId), eq(paymentIntents.direction, 'out'), eq(paymentIntents.status, 'pending')))
    .limit(1);
  if (open) throw new AppError('conflict', 'A payment for this is already being sent. Wait for it to finish.');
}
