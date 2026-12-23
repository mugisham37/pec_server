import { and, asc, eq, or, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { parties, partyRoles, type PARTY_ROLES } from '../database/schema/parties.js';
import { CompanyContext } from '../shared/tenancy.js';
import { findMatch, sealContact, type ContactInput } from './identity.js';

export type PartyRole = (typeof PARTY_ROLES)[number];
export type LinkInput = ContactInput & { name: string; kind?: 'person' | 'company'; tin?: string | null; role: PartyRole };

/**
 * Find-or-create a party by blind index / TIN, give it the role and return its id.
 * Call it early in the transaction (before audit writes) so the advisory locks stay in one order.
 */
export async function linkParty(tx: Tx, key: string, input: LinkInput): Promise<string>;
export async function linkParty(tx: Tx, key: string, input: LinkInput, opts: { onlyIfReachable: boolean }): Promise<string | null>;
export async function linkParty(tx: Tx, key: string, input: LinkInput, opts?: { onlyIfReachable: boolean }): Promise<string | null> {
  const { companyId, userId } = CompanyContext.require();
  const sealed = sealContact(key, input);
  const tin = input.tin?.replace(/\s/g, '') || null;
  if (opts?.onlyIfReachable && !sealed.phoneBidx && !sealed.emailBidx) return null;

  const wanted = { ...sealed, tin };
  const match = (['phoneBidx', 'emailBidx', 'nationalIdBidx', 'tin'] as const).filter((k) => wanted[k]);
  // Two requests for the same person must not both create a party.
  for (const value of match.map((k) => wanted[k]!).sort()) {
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`party:${companyId}:${value}`}, 0))`);
  }
  const candidates = match.length
    ? await tx
        .select()
        .from(parties)
        .where(and(eq(parties.companyId, companyId), eq(parties.status, 'active'), or(...match.map((k) => eq(parties[k], wanted[k]!)))))
        .orderBy(asc(parties.createdAt))
    : [];
  let id = findMatch(candidates, wanted)?.id;
  if (!id) {
    const [row] = await tx
      .insert(parties)
      .values({ companyId, createdBy: userId, name: input.name, kind: input.kind ?? 'person', tin, ...sealed })
      .returning({ id: parties.id });
    id = row!.id;
  }
  await tx.insert(partyRoles).values({ companyId, createdBy: userId, partyId: id, role: input.role }).onConflictDoNothing({ target: [partyRoles.partyId, partyRoles.role] });
  return id;
}
