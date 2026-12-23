import { z } from 'zod';
import { INTENT_METHODS, INTENT_PURPOSES, INTENT_STATUSES } from '../database/schema/payments.js';
import { Money } from '../shared/money.js';
import { pageQuerySchema } from '../shared/pagination.js';

const amount = Money.schema.refine((n) => n > 0n, 'Amount must be greater than 0.');
const phone = z.string().regex(/^\+?[\d ]{9,16}$/, 'Enter a valid phone number.');
const subject = z.object({ type: z.enum(['lease', 'rent-invoice', 'order', 'ticket-sale', 'payout', 'requisition', 'payment-intent']), id: z.uuid() });

export const id = z.uuid();
export const listQuery = pageQuerySchema.extend({
  status: z.enum(INTENT_STATUSES).optional(),
  purpose: z.enum(INTENT_PURPOSES).optional(),
  method: z.enum(INTENT_METHODS).optional(),
  direction: z.enum(['in', 'out']).optional(),
  partyId: z.uuid().optional(),
  subjectId: z.uuid().optional(),
  /** Money moved that no business record claimed. */
  unapplied: z.stringbool().optional(),
});
export const createSchema = z.object({
  purpose: z.enum(['rent-invoice', 'deposit', 'shop-order', 'ticket-order', 'payout']),
  subject,
  amount: amount.optional(),
  method: z.enum(['momo', 'airtel', 'card', 'bank', 'cash']),
  phone: phone.optional(),
  email: z.email().optional(),
  accountId: z.uuid().optional(),
  /** Send it to the provider right away. */
  start: z.boolean().default(true),
});
export const manualSchema = z
  .object({
    intentId: z.uuid().optional(),
    purpose: createSchema.shape.purpose.optional(),
    subject: subject.optional(),
    amount: amount.optional(),
    channel: z.enum(['cash', 'bank']),
    accountId: z.uuid().optional(),
    reference: z.string().trim().min(4).max(60).optional(),
  })
  .refine((v) => !!v.intentId || (!!v.purpose && !!v.subject), 'Give the payment, or what it is for.')
  .refine((v) => v.channel === 'cash' || !!v.reference, 'Enter the bank reference.');
export const refundSchema = z.object({ amount: amount.optional(), reason: z.string().trim().min(5).max(300) });
export const payNowSchema = z.object({ method: z.enum(['momo', 'airtel', 'bank', 'cash']), accountId: z.uuid().optional(), phone: phone.optional(), /** A saved method of the payee, instead of typing the number. */ methodId: z.uuid().optional() });
export const methodBody = z.object({ kind: z.enum(['momo', 'airtel', 'bank']), number: z.string().trim().min(5).max(34), label: z.string().trim().max(60).default(''), bank: z.string().trim().max(60).optional(), isDefault: z.boolean().default(false) });
export const accountListQuery = pageQuerySchema.extend({ status: z.enum(INTENT_STATUSES).optional() });
export const accountPaySchema = z
  .object({ method: z.enum(['momo', 'airtel', 'card']), phone: phone.optional(), methodId: z.uuid().optional(), /** Keep the card for next time. */ saveCard: z.boolean().optional() })
  .refine((v) => v.method === 'card' || !!v.phone || !!v.methodId, 'Enter the phone number to charge.');
export const hookProvider = z.enum(['momo', 'airtel', 'flutterwave', 'africastalking', 'pindo', 'whatsapp', 'simulator']);

/* Responses (OpenAPI only). */
export const methodView = z.object({ id: z.uuid(), partyId: z.uuid(), kind: z.enum(['momo', 'airtel', 'bank', 'card']), label: z.string(), last4: z.string(), bank: z.string().nullable(), isDefault: z.boolean() });
export const methodList = z.object({ items: z.array(methodView) });
export const payeeMethodList = z.object({ items: z.array(methodView.extend({ partyName: z.string() })) });
