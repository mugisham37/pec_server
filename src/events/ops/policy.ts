/** Ticketing rules an event adds on top of its ticket types. Plain functions: checkout and the box office call them in their own transaction. */
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { holds } from '../../database/schema/commerce.js';
import { eventRecords } from '../../database/schema/events-v2.js';
import { ticketSales, ticketTypes } from '../../database/schema/events.js';
import { kigaliDate } from '../../domain/dates.js';
import { AppError } from '../../shared/errors.js';
import { tierPrice, type Tier } from './rules.js';

type TypeRow = { id: string; eventId: string; price: bigint };

export type Policy = {
  /** Added per ticket unit and shown to the buyer as a fee. */
  bookingFee: bigint;
  /** Most tickets one phone number may hold for this event; 0 = no limit. */
  perBuyer: number;
  reentry: boolean;
  transfers: boolean;
  refunds: boolean;
};
const DEFAULTS = { bookingFee: 0n, perBuyer: 0, reentry: false, transfers: true, refunds: true } satisfies Policy;

const recordsOf = (tx: Tx, eventId: string, kind: string) =>
  tx.select().from(eventRecords).where(and(eq(eventRecords.eventId, eventId), eq(eventRecords.kind, kind), ne(eventRecords.status, 'archived')));

export async function policyOf(tx: Tx, eventId: string): Promise<Policy> {
  const [row] = await recordsOf(tx, eventId, 'policy');
  if (!row) return { ...DEFAULTS };
  const d = row.data as Partial<Record<keyof Policy, unknown>>;
  return { ...DEFAULTS, ...(d as Partial<Policy>), bookingFee: BigInt((d.bookingFee as string | undefined) ?? 0) };
}

/** Sold or waiting to be paid, per ticket type. */
export async function soldOf(tx: Tx, ticketTypeId: string) {
  const [{ n }] = await tx
    .select({ n: sql<number>`coalesce(sum(${ticketSales.qty}), 0)`.mapWith(Number) })
    .from(ticketSales)
    .where(and(eq(ticketSales.ticketTypeId, ticketTypeId), ne(ticketSales.status, 'refunded')));
  return n;
}

/** What is left to sell: quantity less sales and other people's live holds. */
export async function availableOf(tx: Tx, type: { id: string; quantity: number }, now = new Date()) {
  const [{ held }] = await tx
    .select({ held: sql<number>`coalesce(sum(${holds.qty}), 0)`.mapWith(Number) })
    .from(holds)
    .where(and(eq(holds.ticketTypeId, type.id), eq(holds.status, 'active'), gt(holds.expiresAt, now)));
  return Math.max(0, type.quantity - (await soldOf(tx, type.id)) - held);
}

/** The price of one unit now, after date / sold-count steps and group tiers. */
export async function priceNow(tx: Tx, type: TypeRow, qty: number, today = kigaliDate(new Date())) {
  const tiers = (await recordsOf(tx, type.eventId, 'tier'))
    .map((r) => r.data as { ticketTypeId: string; price: string; from?: string; afterSold?: number; minQty?: number })
    .filter((t) => t.ticketTypeId === type.id);
  if (!tiers.length) return type.price;
  return tierPrice(type.price, tiers.map((t): Tier => ({ ...t, price: BigInt(t.price) })), { today, qty, sold: await soldOf(tx, type.id) });
}

/** How many people one unit of this ticket type admits (tables, family and group bundles). */
export async function admitsOf(tx: Tx, ticketTypeId: string) {
  return (await typeMeta(tx, ticketTypeId)).admits;
}

/** Bundle size and, for day passes of multi-day events, the days the ticket is good for. */
export async function typeMeta(tx: Tx, ticketTypeId: string): Promise<{ admits: number; days: string[] }> {
  const [row] = await tx
    .select({ data: eventRecords.data })
    .from(eventRecords)
    .where(and(eq(eventRecords.kind, 'type-meta'), ne(eventRecords.status, 'archived'), sql`${eventRecords.data}->>'ticketTypeId' = ${ticketTypeId}`))
    .limit(1);
  const d = row?.data as { admits?: number; days?: string[] } | undefined;
  return { admits: d?.admits ?? 1, days: d?.days ?? [] };
}

/** Invite-only types a presale or access code opens. */
export async function unlocked(tx: Tx, eventId: string, code: string | undefined, today: string): Promise<Set<string>> {
  if (!code) return new Set();
  const rows = await recordsOf(tx, eventId, 'access-code');
  return new Set(
    rows.flatMap((r) => {
      const d = r.data as { code: string; ticketTypeIds: string[]; until?: string };
      return d.code.toUpperCase() === code.trim().toUpperCase() && (!d.until || today <= d.until) ? d.ticketTypeIds : [];
    }),
  );
}

/** The per-buyer cap, counted over this phone's live sales. */
export async function assertBuyerCap(tx: Tx, eventId: string, phone: string, wanted: number) {
  const { perBuyer } = await policyOf(tx, eventId);
  if (!perBuyer) return;
  const [{ n }] = await tx
    .select({ n: sql<number>`coalesce(sum(${ticketSales.qty}), 0)`.mapWith(Number) })
    .from(ticketSales)
    .where(and(eq(ticketSales.eventId, eventId), eq(ticketSales.buyerPhone, phone), inArray(ticketSales.status, ['paid', 'pending'])));
  if (n + wanted > perBuyer) throw new AppError('conflict', `Each buyer can have at most ${perBuyer} tickets for this event.`);
}

export const ticketTypesOf = (tx: Tx, eventId: string) => tx.select().from(ticketTypes).where(eq(ticketTypes.eventId, eventId));
