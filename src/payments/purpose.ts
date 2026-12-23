import { Injectable } from '@nestjs/common';
import type { Tx } from '../database/database.module.js';
import type { paymentIntents } from '../database/schema/payments.js';
import type { PaymentMethod } from '../domain/common.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';

export type Intent = typeof paymentIntents.$inferSelect;
export type Subject = { type: string; id: string | null };
export type Wanted = { amount?: bigint; method: string; phone?: string; savedPhone?: boolean };
export type Described = { amount: bigint; direction: 'in' | 'out'; partyId?: string | null; phone?: string; name?: string; label: string };
/** How the money moved, for the business record. */
export type Booking = { method: PaymentMethod; accountId: string; reference: string };

export interface PaymentPurposeHandler {
  readonly purposes: Intent['purpose'][];
  /** May this staff member ask for, or record, this payment? */
  authorize(user: SessionUser): void;
  /** Checks the record can take the money; the amount comes from the record, never from trust. */
  describe(tx: Tx, subject: Subject, wanted: Wanted, user: SessionUser): Promise<Described>;
  /** Calls the existing business service. Runs inside the intent's transaction. */
  apply(tx: Tx, intent: Intent, actor: SessionUser, booking: Booking): Promise<unknown>;
  /** The provider refused: tell whoever must act. */
  failed?(tx: Tx, intent: Intent, reason?: string): Promise<unknown>;
}

@Injectable()
export class PaymentPurposeRegistry {
  private readonly handlers = new Map<string, PaymentPurposeHandler>();

  register(handler: PaymentPurposeHandler) {
    for (const purpose of handler.purposes) this.handlers.set(purpose, handler);
  }
  get(purpose: string) {
    const handler = this.handlers.get(purpose);
    if (!handler) throw new AppError('invalid', `Payments for "${purpose}" are not supported yet.`);
    return handler;
  }
}
