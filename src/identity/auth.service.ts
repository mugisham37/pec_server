import { PasswordHasher, SessionService, SignInService, type IssuedSession } from '@nestjs/authentication';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { HttpAdapterHost } from '@nestjs/core';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { companies, loginEvents, platformUsers, users } from '../database/schema/index.js';
import { CSRF_COOKIE } from '../shared/auth/access.guard.js';
import { blindIndex, encrypt, hmac, sha256 } from '../shared/auth/secrets.js';
import { platformId, platformKey } from '../shared/auth/session-auth.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { REDIS } from '../shared/redis.module.js';
import { LinksService } from './links.service.js';
import { LockoutService } from './lockout.service.js';


export type Http = { req: { headers: Record<string, string | string[] | undefined>; ip?: string }; res: unknown };

/** A sign-in identity: a company user or a platform user (`key` = `p:<id>`). */
type Account = {
  key: string;
  email: string;
  name: string;
  role: string;
  platform: boolean;
  companyId: string | null;
  passwordHash: string | null;
  active: boolean;
  invited: boolean;
};

export const maskEmail = (email: string) => {
  const [name = '', domain = ''] = email.split('@');
  return `${name.slice(0, 2)}***@${domain}`;
};

/** Only same-site paths survive `next`. */
export const safeNext = (next?: string) => (next && /^\/(?![/\\])/.test(next) && !/^\/(sign-in|forgot-password|reset-password|invite)/.test(next) ? next : undefined);

export const homeFor = (role: string) => (role === 'ceo' || role === 'finance-manager' ? '/dashboard' : role === 'door-staff' ? '/events/check-in' : '/');


/** Everything here runs before (or without) a company session, so it uses the raw client. */
@Injectable()
export class AuthService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: ConfigService<Env, true>,
    private readonly adapterHost: HttpAdapterHost,
    private readonly clock: Clock,
    private readonly hasher: PasswordHasher,
    private readonly signIns: SignInService,
    private readonly sessionService: SessionService,
    private readonly lockout: LockoutService,
    private readonly links: LinksService,
  ) {}

  private appendCookie(http: Http, cookie: string) {
    this.adapterHost.httpAdapter.appendHeader(http.res as never, 'Set-Cookie', cookie);
  }

  /** Readable by the front end, which echoes it in `x-csrf-token`. */
  setCsrf(http: Http, sessionId: string) {
    const value = hmac(this.config.get('CSRF_SECRET', { infer: true }), sessionId);
    this.appendCookie(http, `${CSRF_COOKIE}=${value}; Path=/; Max-Age=2592000; Secure; SameSite=Lax`);
    return value;
  }

  async accountByEmail(email: string): Promise<Account | undefined> {
    const [row] = await this.db
      .select({ user: users, companyStatus: companies.status })
      .from(users)
      .innerJoin(companies, eq(companies.id, users.companyId))
      .where(and(sql`lower(${users.email}) = ${email.toLowerCase()}`, isNull(users.revokedAt)));
    if (row) return companyAccount(row.user, row.companyStatus);
    const [admin] = await this.db.select().from(platformUsers).where(eq(platformUsers.email, email.toLowerCase()));
    return admin && platformAccount(admin);
  }

  async account(key: string): Promise<Account | undefined> {
    const pid = platformId(key);
    if (pid) {
      const [admin] = await this.db.select().from(platformUsers).where(eq(platformUsers.id, pid));
      return admin && platformAccount(admin);
    }
    const [row] = await this.db
      .select({ user: users, companyStatus: companies.status })
      .from(users)
      .innerJoin(companies, eq(companies.id, users.companyId))
      .where(and(eq(users.id, key), isNull(users.revokedAt)));
    return row && companyAccount(row.user, row.companyStatus);
  }

  private async logLogin(account: Account, success: boolean, http: Http) {
    if (!account.companyId) return;
    await this.db
      .insert(loginEvents)
      .values({ companyId: account.companyId, userId: account.key, success, ip: http.req.ip, device: String(http.req.headers['user-agent'] ?? '').slice(0, 300) });
  }

  private async signedIn(account: Account, issued: IssuedSession, http: Http, next?: string) {
    await this.logLogin(account, true, http);
    const now = this.clock.now();
    const table = account.platform ? platformUsers : users;
    await this.db.update(table).set({ lastLoginAt: now }).where(eq(table.id, platformId(account.key) ?? account.key));
    this.setCsrf(http, issued.session.id);
    return { status: 'ok' as const, next: account.platform ? '/platform' : (safeNext(next) ?? homeFor(account.role)) };
  }

  async signIn(input: { email: string; password: string; next?: string }, http: Http) {
    const attempt = await this.lockout.attempt(input.email);
    if (attempt.locked) return { status: 'locked' as const, until: attempt.until };

    const account = await this.accountByEmail(input.email);
    // Always verify, against a dummy hash for unknown emails, so timing reveals nothing.
    const ok = await this.hasher.verify(input.password, account?.passwordHash);
    if (!account || !ok) {
      if (account) await this.logLogin(account, false, http);
      if (attempt.triesLeft === 0) return { status: 'locked' as const, until: (await this.lockout.lockedFor(input.email)).until };
      return { status: 'invalid' as const, triesLeft: attempt.triesLeft };
    }
    await this.lockout.clear(input.email);
    if (!account.active) return { status: 'deactivated' as const };

    const issued = await this.signIns.signIn(account.key, { method: 'password' });
    return this.signedIn(account, issued, http, input.next);
  }

  signOut() {
    return this.signIns.signOut();
  }

  async forgot(email: string) {
    const key = `auth:forgot:${sha256(email)}`;
    const n = await this.redis.incr(key);
    if (n === 1) await this.redis.expire(key, 600);
    if (n > 3) return;
    // Not awaited: the answer must take as long whether or not the account exists.
    void this.accountByEmail(email)
      .then((account) => (account?.active && !account.invited ? this.links.send('reset', account.key, account.email, account.companyId ?? undefined) : undefined))
      .catch((error: unknown) => console.error('password reset mail failed', error));
  }

  async checkReset(token: string) {
    const key = await this.links.peek('reset', token);
    const account = key ? await this.account(key) : undefined;
    return account ? { valid: true, email: maskEmail(account.email) } : { valid: false };
  }

  private async setPassword(key: string, password: string) {
    const passwordHash = await this.hasher.hash(password);
    const pid = platformId(key);
    if (pid) await this.db.update(platformUsers).set({ passwordHash }).where(eq(platformUsers.id, pid));
    else await this.db.update(users).set({ passwordHash }).where(eq(users.id, key));
  }

  private assertNotEmail(password: string, email: string) {
    if (password.toLowerCase().includes(email.split('@')[0].toLowerCase())) throw new AppError('invalid', "Don't include your email in the password.");
  }

  async reset(token: string, password: string) {
    const expired = () => new AppError('conflict', 'This link has expired or was already used.');
    const peeked = await this.links.peek('reset', token);
    const account = peeked ? await this.account(peeked) : undefined;
    if (!account?.active) throw expired();
    this.assertNotEmail(password, account.email);
    if (!(await this.links.take('reset', token))) throw expired();
    await this.setPassword(account.key, password);
    await this.lockout.clear(account.email);
    await this.sessionService.revokeAll(account.key);
  }

  private async invited(token: string) {
    const key = await this.links.peek('invite', token);
    const account = key ? await this.account(key) : undefined;
    return account?.invited ? account : undefined;
  }

  async checkInvite(token: string) {
    const account = await this.invited(token);
    return account ? { expired: false, name: account.name, email: account.email, role: account.role } : { expired: true };
  }

  async acceptInvite(token: string, input: { name?: string; phone?: string; password: string }, http: Http) {
    const expired = () => new AppError('conflict', 'This invite has expired or was already used.');
    const account = await this.invited(token);
    if (!account) throw expired();
    this.assertNotEmail(input.password, account.email);
    if (!(await this.links.take('invite', token))) throw expired();
    await this.setPassword(account.key, input.password);
    const pid = platformId(account.key);
    const pii = this.config.get('PII_KEY', { infer: true });
    if (pid) await this.db.update(platformUsers).set({ status: 'active', ...(input.name && { name: input.name }) }).where(eq(platformUsers.id, pid));
    else {
      await this.db
        .update(users)
        .set({
          status: 'active',
          ...(input.name && { name: input.name }),
          ...(input.phone && { phoneEnc: encrypt(pii, input.phone), phoneBidx: blindIndex(pii, input.phone.replaceAll(' ', '')) }),
        })
        .where(eq(users.id, account.key));
    }
    const issued = await this.signIns.signIn(account.key, { method: 'invite' });
    return this.signedIn({ ...account, active: true }, issued, http, '/?welcome=1');
  }
}

function companyAccount(u: typeof users.$inferSelect, companyStatus: string): Account {
  return {
    key: u.id,
    email: u.email,
    name: u.name,
    role: u.role,
    platform: false,
    companyId: u.companyId,
    passwordHash: u.passwordHash,
    active: u.status === 'active' && companyStatus === 'active',
    invited: u.status === 'invited' && companyStatus === 'active',
  };
}
function platformAccount(a: typeof platformUsers.$inferSelect): Account {
  return { key: platformKey(a.id), email: a.email, name: a.name, role: a.role, platform: true, companyId: null, passwordHash: a.passwordHash, active: a.status === 'active', invited: a.status === 'invited' };
}
