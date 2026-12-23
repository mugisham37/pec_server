import { AuthenticationStorage, type SessionRecord, type SessionStore } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, isNull, lt } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { platformSessions, sessions, users } from '../../database/schema/index.js';
import { CacheBus } from '../cache-bus.js';
import { platformId, platformKey } from './session-auth.js';

export function describeDevice(userAgent = '') {
  const pick = (names: [RegExp, string][]) => names.find(([re]) => re.test(userAgent))?.[1] ?? 'Unknown';
  return {
    device: /Mobile|Android|iPhone/.test(userAgent) ? 'Phone' : 'Computer',
    browser: pick([[/Edg\//, 'Edge'], [/Firefox\//, 'Firefox'], [/Chrome\//, 'Chrome'], [/Safari\//, 'Safari']]),
    os: pick([[/Android/, 'Android'], [/iPhone|iPad/, 'iOS'], [/Windows/, 'Windows'], [/Mac OS/, 'macOS'], [/Linux/, 'Linux']]),
  };
}

/** Sessions in Postgres. Runs outside any company context, so it uses the raw client. */
@Injectable()
export class AuthStore implements SessionStore {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    storage: AuthenticationStorage,
    private readonly bus: CacheBus,
  ) {
    storage.registerSource({ sessions: this });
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
    const values = { tokenHash: r.id, ip: meta.ip, createdAt: r.createdAt, lastSeenAt: r.lastActiveAt, expiresAt: r.expiresAt };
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
}

function record(id: string, userId: string, s: { createdAt: Date; lastSeenAt: Date; expiresAt: Date; ip: string | null }): SessionRecord {
  return {
    id,
    userId,
    createdAt: s.createdAt,
    lastActiveAt: s.lastSeenAt,
    expiresAt: s.expiresAt,
    ...(s.ip && { metadata: { ip: s.ip } }),
  };
}

