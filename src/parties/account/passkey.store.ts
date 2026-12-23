import { AuthenticationStorage, type PasskeyChallengeRecord, type PasskeyRecord, type PasskeyStore } from '@nestjs/authentication';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, lt, or, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../database/database.module.js';
import { partyAccounts, partyPasskeys } from '../../database/schema/parties.js';
import { REDIS } from '../../shared/redis.module.js';

const key = (id: string) => `passkey:${id}`;

/** Passkeys of party accounts. Runs before any company is known, so it uses the raw client. */
@Injectable()
export class PartyPasskeyStore implements PasskeyStore {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    storage: AuthenticationStorage,
  ) {
    storage.registerSource({ passkeys: this });
  }

  async savePasskeyChallenge(r: PasskeyChallengeRecord) {
    await this.redis.set(key(r.id), JSON.stringify(r), 'PX', Math.max(1, r.expiresAt.getTime() - r.createdAt.getTime()));
  }

  async consumePasskeyChallenge(id: string): Promise<PasskeyChallengeRecord | undefined> {
    const raw = await this.redis.getdel(key(id));
    if (!raw) return undefined;
    const r = JSON.parse(raw) as PasskeyChallengeRecord;
    return { ...r, createdAt: new Date(r.createdAt), expiresAt: new Date(r.expiresAt) };
  }

  async savePasskey(r: PasskeyRecord) {
    const [account] = await this.db.select({ companyId: partyAccounts.companyId }).from(partyAccounts).where(eq(partyAccounts.id, r.userId));
    if (!account) throw new Error('No account for this passkey.');
    const { id, createdAt, lastUsedAt, ...rest } = r;
    await this.db.insert(partyPasskeys).values({ ...rest, credentialId: id, companyId: account.companyId, createdAt, lastUsedAt });
  }

  async getPasskey(id: string) {
    const [row] = await this.db.select().from(partyPasskeys).where(eq(partyPasskeys.credentialId, id));
    return row && record(row);
  }

  async listUserPasskeys(userId: string) {
    return (await this.db.select().from(partyPasskeys).where(eq(partyPasskeys.userId, userId)).orderBy(asc(partyPasskeys.createdAt))).map(record);
  }

  async touchPasskey(id: string, counter: number, usedAt: Date) {
    const t = partyPasskeys;
    const newer = or(lt(t.counter, counter), and(eq(t.counter, 0), sql`${counter}::int = 0`));
    return (await this.db.update(t).set({ counter, lastUsedAt: usedAt }).where(and(eq(t.credentialId, id), newer)).returning({ id: t.id })).length > 0;
  }

  async deletePasskey(id: string, userId: string) {
    return (await this.db.delete(partyPasskeys).where(and(eq(partyPasskeys.credentialId, id), eq(partyPasskeys.userId, userId))).returning({ id: partyPasskeys.id })).length > 0;
  }
}

const record = (r: typeof partyPasskeys.$inferSelect): PasskeyRecord => ({
  id: r.credentialId,
  userId: r.userId,
  userHandle: r.userHandle,
  publicKey: r.publicKey,
  algorithm: r.algorithm as PasskeyRecord['algorithm'],
  counter: r.counter,
  transports: r.transports ?? undefined,
  createdAt: r.createdAt,
  lastUsedAt: r.lastUsedAt ?? undefined,
});
