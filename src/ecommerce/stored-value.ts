import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { checkoutOrders } from '../database/schema/commerce.js';
import { giftCards, loyaltyEntries, type StoredValue } from '../database/schema/shop.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';

/** Points, gift cards and store credit: money the company already owes the customer (ledger 2620). 1 point = 1 RWF. */

export const storedTotal = (s: StoredValue | null | undefined) => (s ? s.cards.reduce((n, c) => n + BigInt(c.amount), BigInt(s.points)) : 0n);

const who = () => {
  const { companyId, userId } = CompanyContext.require();
  return { companyId, createdBy: userId };
};

export async function pointsBalance(tx: Tx, partyId: string) {
  const [r] = await tx.select({ n: sql<number>`coalesce(sum(${loyaltyEntries.points}), 0)`.mapWith(Number) }).from(loyaltyEntries).where(eq(loyaltyEntries.partyId, partyId));
  return r!.n;
}

/** Two tills or tabs must not spend the same points. */
export const lockPoints = (tx: Tx, partyId: string) => tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`points:${partyId}`}, 0))`);

/** A usable card, locked. */
export async function card(tx: Tx, code: string, today: string) {
  const [c] = await tx.select().from(giftCards).where(eq(giftCards.code, code.trim().toUpperCase())).for('update');
  if (!c || (c.expiresOn && c.expiresOn < today)) throw new AppError('invalid', 'That gift card is not valid.');
  return c;
}

/** Takes up to `max` from the points, then the cards, for one order. */
export async function takeStoredValue(tx: Tx, input: { orderRef: string; max: bigint; today: string; partyId?: string; points?: number; codes?: string[] }): Promise<StoredValue> {
  const used: StoredValue = { partyId: input.partyId, points: 0, cards: [] };
  let left = input.max;
  if (input.points) {
    if (!input.partyId) throw new AppError('forbidden', 'Sign in to spend your points.');
    await lockPoints(tx, input.partyId);
    const have = await pointsBalance(tx, input.partyId);
    used.points = Math.max(0, Math.min(input.points, have, Number(left)));
    if (used.points) await tx.insert(loyaltyEntries).values({ ...who(), partyId: input.partyId, points: -used.points, reason: 'redeemed', orderRef: input.orderRef });
    left -= BigInt(used.points);
  }
  for (const code of [...new Set((input.codes ?? []).map((c) => c.trim().toUpperCase()).filter(Boolean))].sort()) {
    const c = await card(tx, code, input.today);
    const amount = c.balance < left ? c.balance : left;
    if (amount <= 0n) continue;
    await tx.update(giftCards).set({ balance: c.balance - amount }).where(eq(giftCards.id, c.id));
    used.cards.push({ id: c.id, code: c.code, amount: String(amount) });
    left -= amount;
  }
  return used;
}

/** What an order was (partly) paid with in stored value. */
export async function storedValueOf(tx: Tx, orderRef: string) {
  const [c] = await tx.select({ storedValue: checkoutOrders.storedValue }).from(checkoutOrders).where(and(eq(checkoutOrders.kind, 'shop'), eq(checkoutOrders.orderRef, orderRef)));
  return c?.storedValue ?? undefined;
}

/** Gives it back (order expired or cancelled). Safe to call twice: the record is cleared. */
export async function returnStoredValue(tx: Tx, orderRef: string): Promise<bigint> {
  const [c] = await tx.select().from(checkoutOrders).where(and(eq(checkoutOrders.kind, 'shop'), eq(checkoutOrders.orderRef, orderRef))).for('update');
  const used = c?.storedValue;
  if (!used) return 0n;
  if (used.points && used.partyId) await tx.insert(loyaltyEntries).values({ ...who(), partyId: used.partyId, points: used.points, reason: 'released', orderRef }).onConflictDoNothing();
  for (const g of used.cards) await tx.update(giftCards).set({ balance: sql`${giftCards.balance} + ${g.amount}::bigint` }).where(eq(giftCards.id, g.id));
  await tx.update(checkoutOrders).set({ storedValue: null }).where(eq(checkoutOrders.id, c!.id));
  return storedTotal(used);
}
