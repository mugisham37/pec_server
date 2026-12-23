import { z } from 'zod';
import { PaymentMethod } from '../domain/common.js';

const id = z.uuid();
const text = (max: number) => z.string().trim().max(max);

export const slugParam = z.string().max(120);
export const channel = z.enum(['web', 'pos', 'box-office', 'whatsapp', 'agent']);
const line = z.object({ type: z.enum(['variant', 'ticket-type']), id, qty: z.number().int().min(1).max(100), seatIds: z.array(id).max(100).optional() });
export const cartBody = z.object({
  lines: z.array(line).min(1).max(50),
  code: text(40).optional(),
  /** Presale / invite-only tickets. */
  accessCode: text(40).optional(),
  pickup: z.boolean().default(false),
  /** Delivery zone; its fee replaces the default. */
  zoneId: id.optional(),
  channel: channel.default('web'),
  /** Staff tills only: prices and limits for a known customer. */
  partyId: id.optional(),
  phone: text(30).optional(),
  /** Gift cards / store credit (by code) and, for a signed-in account, loyalty points. */
  redeem: z.object({ codes: z.array(text(40)).max(5).default([]), points: z.number().int().min(0).max(100_000_000).default(0) }).optional(),
});
export const holdBody = cartBody.extend({ queueToken: id.optional() });
export const orderBody = cartBody.extend({
  token: id,
  buyer: z.object({ name: text(120).min(1), phone: text(30).min(9), email: z.email().max(254).optional() }),
  method: PaymentMethod.extract(['momo', 'airtel', 'card', 'cash', 'bank']).default('momo'),
  area: text(80).optional(),
  slot: text(40).optional(),
  address: text(300).optional(),
});
export const releaseBody = z.object({ token: id });
export const queueQuery = z.object({ token: id });
export const catalogQuery = z.object({ category: text(40).optional(), q: text(80).optional(), cursor: z.string().max(512).optional(), limit: z.coerce.number().int().min(1).max(100).default(24) });

const scope = z.object({ productIds: z.array(id).max(500).optional(), categories: z.array(text(40)).max(20).optional(), eventIds: z.array(id).max(100).optional(), ticketTypeIds: z.array(id).max(200).optional() });
const when = z.iso.datetime({ offset: true }).transform((s) => new Date(s));
const money = z.string().regex(/^\d{1,15}$/).transform((s) => BigInt(s));
export const promotionBody = z
  .object({
    name: text(120).min(1),
    code: text(40).min(2).toUpperCase().nullable().default(null),
    kind: z.enum(['percent', 'amount', 'bxgy', 'bundle', 'free-delivery']),
    value: money.default(0n),
    buyQty: z.number().int().positive().nullable().default(null),
    getQty: z.number().int().positive().nullable().default(null),
    scope: scope.default({}),
    minSpend: money.nullable().default(null),
    limitPerParty: z.number().int().positive().nullable().default(null),
    limitTotal: z.number().int().positive().nullable().default(null),
    startsAt: when.nullable().default(null),
    endsAt: when.nullable().default(null),
    active: z.boolean().default(true),
  })
  .refine((p) => p.kind !== 'percent' || (p.value >= 1n && p.value <= 100n), { message: 'Enter 1 to 100 percent', path: ['value'] })
  .refine((p) => p.kind !== 'bxgy' || (p.buyQty && p.getQty), { message: 'Enter the buy and get quantities', path: ['buyQty'] })
  .refine((p) => p.kind !== 'bundle' || (p.scope.productIds?.length ?? 0) >= 2, { message: 'A bundle needs at least two products', path: ['scope'] });

export const priceListBody = z.object({
  name: text(120).min(1),
  active: z.boolean().default(true),
  startsAt: when.nullable().default(null),
  endsAt: when.nullable().default(null),
  priority: z.number().int().default(0),
  partyIds: z.array(id).max(1000).default([]),
  items: z.array(z.object({ type: z.enum(['variant', 'ticket-type']), sellableId: id, price: money, minQty: z.number().int().positive().default(1) })).max(2000),
});
export const waitingRoomBody = z.object({ size: z.number().int().positive().max(100_000).nullable() });
export const idParam = id;
export const retryBody = z.object({ method: z.enum(['momo', 'airtel', 'card']), phone: z.string().max(20) });
