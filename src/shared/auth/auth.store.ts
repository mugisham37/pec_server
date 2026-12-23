import { AuthenticationStorage, type MfaStore, type SessionRecord, type SessionStore, type TotpRecord } from '@nestjs/authentication';
import { Inject, Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, count, eq, isNull, lt, or, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Database } from '../../database/database.module.js';
import { backupCodes, platformSessions, platformUsers, sessions, totpSecrets, users } from '../../database/schema/index.js';
import { CacheBus } from '../cache-bus.js';
import { REDIS } from '../redis.module.js';
import { platformId, platformKey } from './session-auth.js';
import { uuidv7 } from '../ids.js';

const failureKey = (userId: string) => `mfa:fail:${userId}`;

export function describeDevice(userAgent = '') {
  const pick = (names: [RegExp, string][]) => names.find(([re]) => re.test(userAgent))?.[1] ?? 'Unknown';
  return {
    device: /Mobile|Android|iPhone/.test(userAgent) ? 'Phone' : 'Computer',
    browser: pick([[/Edg\//, 'Edge'], [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']]),
    os: pick([[/Android/, 'Android'], [/iPhone|iPad/, 'iOS'], [/Windows/, 'Windows'], [/Mac OS/, 'macOS'], [/Linux/, 'Linux']]),
  };
}

/** Sessions and second factors in Postgres. Runs outside any company context, so it uses the raw client. */
@Injectable()
export class AuthStore implements SessionStore, MfaStore {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    storage: AuthenticationStorage,
    private readonly bus: CacheBus,
  ) {
    storage.registerSource({ sessions: this, mfa: this });
  }

  private async companyOf(userId: string) {
    const [u] = await this.db.select({ companyId: users.companyId }).from(users).where(eq(users.id, userId));
    if (!u) throw new Error(`No user ${userId}`);
    return u.companyId;
  }

  /* sessions: the record id is the token's SHA-256 */

  async getSession(id: string) {
    const [s] = await this.db.select().from(sessions).where(and(eq(sessions.tokenHash, id), isNull(sessions.revokedAt)));
    if (s) return record(s.tokenHash, s.userId, s);
    const [p] = await this.db.select().from(platformSessions).where(eq(platformSessions.tokenHash, id));
    return p && record(p.tokenHash, platformKey(p.platformUserId), p);
  }

  async createSession(r: SessionRecord) {
    const meta = (r.metadata ?? {}) as { ip?: string; userAgent?: string };
    const values = { tokenHash: r.id, mfa: r.mfa ?? null, ip: meta.ip, createdAt: r.createdAt, lastSeenAt: r.lastActiveAt, expiresAt: r.expiresAt };
    const pid = platformId(r.userId);
    if (pid) return void (await this.db.insert(platformSessions).values({ ...values, platformUserId: pid, device: meta.userAgent }));
    await this.db.insert(sessions).values({ ...values, ...describeDevice(meta.userAgent), userId: r.userId, companyId: await this.companyOf(r.userId) });
  }

  async touchSession(id: string, at: Date) {
    await this.db.update(sessions).set({ lastSeenAt: at }).where(and(eq(sessions.tokenHash, id), lt(sessions.lastSeenAt, at)));
    await this.db.update(platformSessions).set({ lastSeenAt: at }).where(and(eq(platformSessions.tokenHash, id), lt(platformSessions.lastSeenAt, at)));
  }

  async deleteSession(id: string) {
    await this.bus.bust();
    const a = await this.db.delete(sessions).where(eq(sessions.tokenHash, id)).returning({ id: sessions.id });
    if (a.length) return true;
    const b = await this.db.delete(platformSessions).where(eq(platformSessions.tokenHash, id)).returning({ id: platformSessions.tokenHash });
    return b.length > 0;
  }

  async listUserSessions(userId: string) {
    const pid = platformId(userId);
    if (pid) return (await this.db.select().from(platformSessions).where(eq(platformSessions.platformUserId, pid))).map((s) => record(s.tokenHash, userId, s));
    return (await this.db.select().from(sessions).where(eq(sessions.userId, userId))).map((s) => record(s.tokenHash, userId, s));
  }

  async deleteUserSessions(userId: string) {
    await this.bus.bust();
    const pid = platformId(userId);
    if (pid) await this.db.delete(platformSessions).where(eq(platformSessions.platformUserId, pid));
    else await this.db.delete(sessions).where(eq(sessions.userId, userId));
  }

  /* second factor */

  async getTotp(userId: string): Promise<TotpRecord | undefined> {
    const pid = platformId(userId);
    if (pid) {
      const [p] = await this.db.select().from(platformUsers).where(eq(platformUsers.id, pid));
      return p?.totpSecretEnc ? totp(p.totpSecretEnc, !!p.totpConfirmedAt, p.totpPendingSecretEnc, p.totpLastStep) : undefined;
    }
    const [t] = await this.db.select().from(totpSecrets).where(eq(totpSecrets.userId, userId));
    return t && totp(t.secretEnc, !!t.confirmedAt, t.pendingSecretEnc, t.lastUsedStep);
  }

  async saveTotp(userId: string, r: TotpRecord | null) {
    const pid = platformId(userId);
    const confirmedAt = r?.confirmed ? new Date() : null;
    const step = r?.lastUsedStep ?? null;
    if (pid) {
      await this.db
        .update(platformUsers)
        .set({
          totpSecretEnc: r?.secret ?? null,
          totpPendingSecretEnc: r?.pendingSecret ?? null,
          totpConfirmedAt: confirmedAt,
          totpLastStep: r ? sql`greatest(${platformUsers.totpLastStep}, ${step}::int)` : null,
        })
        .where(eq(platformUsers.id, pid));
      return;
    }
    if (!r) await this.db.delete(totpSecrets).where(eq(totpSecrets.userId, userId));
    else {
      const set = { secretEnc: r.secret, pendingSecretEnc: r.pendingSecret ?? null, confirmedAt };
      await this.db
        .insert(totpSecrets)
        .values({ ...set, userId, companyId: await this.companyOf(userId), lastUsedStep: step })
        .onConflictDoUpdate({ target: totpSecrets.userId, set: { ...set, lastUsedStep: sql`greatest(${totpSecrets.lastUsedStep}, ${step}::int)` } });
    }
    await this.db.update(users).set({ mfa: !!r?.confirmed }).where(eq(users.id, userId));
  }

  async claimTotpStep(userId: string, step: number) {
    const pid = platformId(userId);
    if (pid) {
      const t = platformUsers;
      return (await this.db.update(t).set({ totpLastStep: step }).where(and(eq(t.id, pid), or(isNull(t.totpLastStep), lt(t.totpLastStep, step)))).returning({ id: t.id })).length > 0;
    }
    const t = totpSecrets;
    return (await this.db.update(t).set({ lastUsedStep: step }).where(and(eq(t.userId, userId), or(isNull(t.lastUsedStep), lt(t.lastUsedStep, step)))).returning({ id: t.id })).length > 0;
  }

  async saveRecoveryCodes(userId: string, hashes: string[]) {
    const pid = platformId(userId);
    if (pid) return void (await this.db.update(platformUsers).set({ backupCodeHashes: hashes }).where(eq(platformUsers.id, pid)));
    const companyId = await this.companyOf(userId);
    await this.db.transaction(async (tx) => {
      await tx.delete(backupCodes).where(eq(backupCodes.userId, userId));
      if (hashes.length) await tx.insert(backupCodes).values(hashes.map((codeHash) => ({ id: uuidv7(), userId, companyId, codeHash })));
    });
  }

  async consumeRecoveryCode(userId: string, hash: string) {
    const pid = platformId(userId);
    if (pid) {
      const rows = await this.db
        .update(platformUsers)
        .set({ backupCodeHashes: sql`array_remove(${platformUsers.backupCodeHashes}, ${hash})` })
        .where(and(eq(platformUsers.id, pid), sql`${hash} = any(${platformUsers.backupCodeHashes})`))
        .returning({ id: platformUsers.id });
      return rows.length > 0;
    }
    return (await this.db.delete(backupCodes).where(and(eq(backupCodes.userId, userId), eq(backupCodes.codeHash, hash))).returning({ id: backupCodes.id })).length > 0;
  }

  async countRecoveryCodes(userId: string) {
    const pid = platformId(userId);
    if (pid) {
      const [p] = await this.db.select({ h: platformUsers.backupCodeHashes }).from(platformUsers).where(eq(platformUsers.id, pid));
      return p?.h.length ?? 0;
    }
    const [row] = await this.db.select({ n: count() }).from(backupCodes).where(eq(backupCodes.userId, userId));
    return row.n;
  }

  async recordMfaFailure(userId: string, windowMs: number, now: number) {
    const key = failureKey(userId);
    await this.redis.multi().zadd(key, now, uuidv7()).pexpire(key, windowMs).exec();
    return this.countMfaFailures(userId, windowMs, now);
  }
  countMfaFailures(userId: string, windowMs: number, now: number) {
    return this.redis.zcount(failureKey(userId), `(${now - windowMs}`, '+inf');
  }
  async clearMfaFailures(userId: string) {
    await this.redis.del(failureKey(userId));
  }
}

function record(id: string, userId: string, s: { createdAt: Date; lastSeenAt: Date; expiresAt: Date; mfa: string | null; ip: string | null }): SessionRecord {
  return {
    id,
    userId,
    createdAt: s.createdAt,
    lastActiveAt: s.lastSeenAt,
    expiresAt: s.expiresAt,
    ...(s.mfa && { mfa: s.mfa as SessionRecord['mfa'] }),
    ...(s.ip && { metadata: { ip: s.ip } }),
  };
}

const totp = (secret: string, confirmed: boolean, pending: string | null, step: number | null): TotpRecord => ({
  secret,
  confirmed,
  ...(pending && { pendingSecret: pending }),
  ...(step !== null && { lastUsedStep: step }),
});
