/** Pure normalisation, blind-index keys and duplicate matching. */
import { blindIndex, encrypt } from '../shared/auth/secrets.js';

export function normalizePhone(input: string): string | null {
  const s = input.replace(/[\s().-]/g, '');
  const rw = /^(?:\+?250|0)?(7[2389]\d{7})$/.exec(s);
  if (rw) return `+250${rw[1]}`;
  return /^\+?\d{9,15}$/.test(s) ? `+${s.replace('+', '')}` : null;
}
export const normalizeEmail = (input: string) => (/^[^\s@]+@[^\s@]+$/.test(input.trim()) ? input.trim().toLowerCase() : null);
export const normalizeId = (input: string) => input.replace(/\s/g, '').toUpperCase() || null;

export type ContactInput = { phone?: string | null; email?: string | null; nationalId?: string | null };

/** Columns for the PII that was given; a value that does not normalise is left out. */
export function sealContact(key: string, input: ContactInput) {
  const out: Partial<Record<'phoneEnc' | 'phoneBidx' | 'emailEnc' | 'emailBidx' | 'nationalIdEnc' | 'nationalIdBidx', string>> = {};
  const phone = input.phone ? normalizePhone(input.phone) : null;
  const email = input.email ? normalizeEmail(input.email) : null;
  const nid = input.nationalId ? normalizeId(input.nationalId) : null;
  if (phone) Object.assign(out, { phoneEnc: encrypt(key, phone), phoneBidx: blindIndex(key, phone) });
  if (email) Object.assign(out, { emailEnc: encrypt(key, email), emailBidx: blindIndex(key, email) });
  if (nid) Object.assign(out, { nationalIdEnc: encrypt(key, nid), nationalIdBidx: blindIndex(key, nid) });
  return out;
}

export type MatchKeys = { phoneBidx?: string | null; emailBidx?: string | null; tin?: string | null; nationalIdBidx?: string | null };
const MATCH = ['nationalIdBidx', 'tin', 'phoneBidx', 'emailBidx'] as const;

/** Best existing party for new details (oldest first in `candidates`); different TINs or national IDs never match. */
export function findMatch<T extends MatchKeys>(candidates: T[], input: MatchKeys): T | undefined {
  const compatible = candidates.filter((c) => (['tin', 'nationalIdBidx'] as const).every((k) => !c[k] || !input[k] || c[k] === input[k]));
  for (const k of MATCH) {
    const hit = input[k] && compatible.find((c) => c[k] === input[k]);
    if (hit) return hit;
  }
  return undefined;
}

export type DuplicateGroup = { on: 'phone' | 'email' | 'tin'; ids: string[] };

/** Parties sharing a phone, email or TIN. */
export function duplicateGroups(rows: (MatchKeys & { id: string })[]): DuplicateGroup[] {
  const out: DuplicateGroup[] = [];
  const seen = new Set<string>();
  for (const [on, k] of [['tin', 'tin'], ['phone', 'phoneBidx'], ['email', 'emailBidx']] as const) {
    const by = new Map<string, string[]>();
    for (const row of rows) if (row[k]) by.set(row[k]!, [...(by.get(row[k]!) ?? []), row.id]);
    for (const ids of by.values()) {
      const signature = [...ids].sort().join();
      if (ids.length < 2 || seen.has(signature)) continue;
      seen.add(signature);
      out.push({ on, ids });
    }
  }
  return out;
}
