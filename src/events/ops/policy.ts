/** Ticketing rules an event adds on top of its ticket types. Plain functions: checkout and the box office call them in their own transaction. */
import { and, eq, gt, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { holds } from '../../database/schema/commerce.js';
import { eventRecords } from '../../database/schema/events-v2.js';
import { events, ticketSales, ticketTypes, venues } from '../../database/schema/events.js';
import { kigaliDate } from '../../domain/dates.js';
import { seatsOf } from '../../locations/locations.service.js';
import { AppError } from '../../shared/errors.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { tierPrice, type Tier } from './rules.js';

type TypeRow = { id: string; eventId: string; price: bigint };

export type Policy = {
  /** Added per ticket unit and shown to the buyer as a fee. */
  bookingFee: bigint;
  /** The fee at the counter and through agents; unset = the online fee. */
  tillFee?: bigint;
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
  return { ...DEFAULTS, ...(d as Partial<Policy>), bookingFee: BigInt((d.bookingFee as string | undefined) ?? 0), tillFee: d.tillFee == null ? undefined : BigInt(d.tillFee as string) };
}

/** Booking fee per ticket for the channel selling it. */
export const feeFor = (policy: Policy, channel: string) => (['box-office', 'pos', 'agent'].includes(channel) ? (policy.tillFee ?? policy.bookingFee) : policy.bookingFee);

/** Units held per ticket type: live carts and agent or corporate reservations. */
export async function heldByType(tx: Tx, now: Date) {
  const rows = await tx
    .select({ id: holds.ticketTypeId, n: sql<number>`sum(${holds.qty})`.mapWith(Number) })
    .from(holds)
    .where(and(eq(holds.status, 'active'), gt(holds.expiresAt, now)))
    .groupBy(holds.ticketTypeId);
  return new Map(rows.map((r) => [r.id, r.n]));
}

/**
 * Sets capacity aside for a record (agent allocation, corporate booking) as holds it owns: no expiry,
 * replaced on every change, `qty` 0 releases. Call with the event locked.
 */
export async function reserve(tx: Tx, ownerId: string, eventId: string, ticketTypeId: string, qty: number) {
  await tx.update(holds).set({ status: 'released' }).where(and(eq(holds.token, ownerId), eq(holds.status, 'active')));
  if (qty <= 0) return;
  const [type] = await tx.select().from(ticketTypes).where(and(eq(ticketTypes.id, ticketTypeId), eq(ticketTypes.eventId, eventId)));
  if (!type) throw new AppError('not-found', 'Ticket category not found.');
  await assertUnseated(tx, eventId, type.name);
  const left = await availableOf(tx, type);
  if (qty > left) throw new AppError('conflict', left ? `Only ${left} ${type.name} tickets left.` : `${type.name} is sold out.`);
  const { companyId, userId } = CompanyContext.require();
  await tx.insert(holds).values({ companyId, createdBy: userId, token: ownerId, kind: 'ticket', refId: type.id, ticketTypeId: type.id, eventId, qty, expiresAt: new Date('9999-01-01') });
}

/** Seated categories are sold seat by seat, so they cannot be reserved or swapped in bulk. */
export async function assertUnseated(tx: Tx, eventId: string, typeName: string) {
  const [venue] = await tx.select({ locationId: venues.locationId }).from(events).innerJoin(venues, eq(venues.id, events.venueId)).where(eq(events.id, eventId));
  const seats = venue?.locationId ? await seatsOf(tx, venue.locationId) : [];
  if (seats.some((x) => x.priceZone?.toLowerCase() === typeName.toLowerCase())) throw new AppError('conflict', `${typeName} tickets have numbered seats: sell them at the box office or online.`);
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
