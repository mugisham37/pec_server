import { randomInt } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, eq, gt, isNull, lt, sql } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Database, Tx } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { companies, otpCodes, parties, partyAccounts, partyRoles, partySessions } from '../../database/schema/index.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { blindIndex, decrypt, hmac, randomToken, sha256 } from '../../shared/auth/secrets.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { findMatch, normalizeEmail, normalizePhone, sealContact } from '../identity.js';
import { CommsService } from '../../comms/comms.service.js';
import { LANGUAGES } from '../../comms/comms.rules.js';
import { AccountContext, partyScope } from './account.context.js';
import { OtpSender } from './otp-sender.js';
import { CODE_TTL_MS, INVITE_TTL_MS, MAX_ATTEMPTS, otpThrottle } from './otp.rules.js';

export const SESSION_MS = 30 * 86_400_000;
export type Identifier = { phone?: string; email?: string; company?: string; language?: 'en' | 'rw' | 'fr' };
export type VerifyInput = Identifier & { code?: string; token?: string; name?: string };
export type Meta = { ip?: string; userAgent?: string; /** The browser's long-lived device cookie. */ device?: string };

@Injectable()
export class AccountService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly tx: TxService,
    private readonly config: ConfigService<Env, true>,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly sender: OtpSender,
    private readonly comms: CommsService,
  ) {}

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }
  private hashCode(identifier: string, code: string) {
    return hmac(this.config.get('SESSION_SECRET', { infer: true }), `otp:${identifier}:${code}`);
  }

  /** The company named by slug; without one, the only active company. */
  private async companyId(slug?: string) {
    const rows = await this.db
      .select({ id: companies.id })
      .from(companies)
      .where(and(eq(companies.status, 'active'), slug ? eq(companies.slug, slug) : undefined))
      .limit(2);
    if (rows.length !== 1) throw new AppError('invalid', 'Unknown company.');
    return rows[0]!.id;
  }

  private identifier({ phone, email }: Identifier) {
    const to = phone ? normalizePhone(phone) : email ? normalizeEmail(email) : null;
    if (!to) throw new AppError('invalid', 'Enter a valid phone number or email address.');
    return { to, channel: phone ? ('sms' as const) : ('email' as const), bidx: blindIndex(this.key, to) };
  }

  /** Always answers the same way, whether or not the phone or email is known. */
  async requestCode(input: Identifier, meta: Meta) {
    const companyId = await this.companyId(input.company);
    const { to, channel, bidx } = this.identifier(input);
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await CompanyContext.run({ companyId }, () =>
      this.tx.withTx(async (tx) => {
        for (const lock of [`otp:${bidx}`, `otp-ip:${meta.ip}`]) await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${lock}, 0))`);
        const now = this.clock.now();
        const hourAgo = new Date(now.getTime() - 3_600_000);
        const recent = and(eq(otpCodes.companyId, companyId), eq(otpCodes.purpose, 'sign-in'), gt(otpCodes.createdAt, hourAgo));
        const sent = await tx.select({ at: otpCodes.createdAt }).from(otpCodes).where(and(recent, eq(otpCodes.identifierBidx, bidx)));
        const [{ n }] = await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(otpCodes).where(and(recent, eq(otpCodes.ip, meta.ip ?? '')));
        const refused = otpThrottle(sent.map((s) => s.at), n, now);
        if (refused) throw new AppError('conflict', refused);
        await tx.insert(otpCodes).values({ companyId, identifierBidx: bidx, codeHash: this.hashCode(bidx, code), expiresAt: new Date(now.getTime() + CODE_TTL_MS), createdAt: now, ip: meta.ip ?? '' });
      }),
    );
    await CompanyContext.run({ companyId }, () => this.sender.send({ channel, to, code, minutes: CODE_TTL_MS / 60_000, language: input.language }));
    return { sent: true };
  }

  /** Staff invite: a single-use link valid for 72 hours. Runs in the staff's company context. */
  async invite(partyId: string) {
    const { companyId, userId } = CompanyContext.require();
    const token = randomToken();
    const target = await this.tx.withTx(async (tx) => {
      const [p] = await tx.select().from(parties).where(and(eq(parties.id, partyId), eq(parties.companyId, companyId)));
      if (!p) throw new AppError('not-found', 'Person not found.');
      if (p.status !== 'active') throw new AppError('conflict', 'This record is no longer active.');
      const sealed = p.phoneEnc ?? p.emailEnc;
      if (!sealed) throw new AppError('invalid', 'Add a phone number or email address first.');
      const now = this.clock.now();
      const [account] = await tx
        .insert(partyAccounts)
        .values({ companyId, createdBy: userId, partyId, invitedAt: now })
        .onConflictDoUpdate({ target: partyAccounts.partyId, set: { invitedAt: now } })
        .returning();
      if (account!.status === 'disabled') throw new AppError('conflict', 'This account is disabled.');
      await tx.insert(otpCodes).values({ companyId, createdBy: userId, identifierBidx: blindIndex(this.key, partyId), partyId, purpose: 'invite', codeHash: sha256(token), expiresAt: new Date(now.getTime() + INVITE_TTL_MS) });
      await this.audit.record({ action: 'update', entity: 'party', entityId: partyId, entityRef: p.name, summary: `Invited ${p.name} to the customer account`, module: 'parties' });
      return { to: decrypt(this.key, sealed), channel: p.phoneEnc ? ('sms' as const) : ('email' as const), language: LANGUAGES.find((l) => l === p.language) };
    });
    const link = `${this.config.get('APP_ORIGIN', { infer: true })}/account/activate?invite=${token}`;
    await this.sender.send({ ...target, link });
    return { sent: true, channel: target.channel };
  }

  /** A code (or invite token) for a session. An unknown, verified phone or email becomes a new customer. */
  async verify(input: VerifyInput, meta: Meta) {
    const found = input.token ? await this.consumeInvite(input.token) : await this.consumeCode(input);
    return this.openSession(found.companyId, found.partyId, meta, input);
  }

  /** Call once the person has proved who they are (code, invite, password or passkey). */
  openSession(companyId: string, known: string | null, meta: Meta, input: VerifyInput = {}) {
    return CompanyContext.run({ companyId }, () =>
      this.tx.withTx(async (tx) => {
        const partyId = known ?? (await this.partyFor(tx, companyId, input));
        const now = this.clock.now();
        const [account] = await tx
          .insert(partyAccounts)
          .values({ companyId, partyId, status: 'active', lastSignInAt: now })
          .onConflictDoUpdate({ target: partyAccounts.partyId, set: { lastSignInAt: now, failedSignIns: 0, lockedUntil: null } })
          .returning();
        if (account!.status === 'disabled') throw new AppError('forbidden', 'This account is disabled. Contact us.');
        if (account!.status === 'invited') await tx.update(partyAccounts).set({ status: 'active' }).where(eq(partyAccounts.id, account!.id));
        const token = randomToken();
        const sessionId = uuidv7();
        const device = meta.device ?? randomToken();
        const deviceHash = sha256(device);
        const earlier = await tx.select({ device: partySessions.deviceHash }).from(partySessions).where(eq(partySessions.accountId, account!.id));
        await tx.insert(partySessions).values({ id: sessionId, companyId, accountId: account!.id, partyId, tokenHash: sha256(token), expiresAt: new Date(now.getTime() + SESSION_MS), ip: meta.ip, userAgent: meta.userAgent?.slice(0, 300), deviceHash });
        // A device this account has not used before: tell the person.
        if (earlier.length && !earlier.some((s) => s.device === deviceHash))
          await this.comms.send('generic', { partyId }, { title: 'New sign-in', body: 'Your PEC account was just signed in on a new device. Not you? Open Security and sign that device out.' });
        await this.audit.record({ action: 'login', entity: 'party', entityId: partyId, summary: 'Customer account sign-in', module: 'parties' });
        return { token, sessionId, partyId, device };
      }),
    );
  }

  /** The account a phone or email signs in to; nothing is created. */
  async findByIdentifier(input: Identifier) {
    const companyId = await this.companyId(input.company);
    const sealed = sealContact(this.key, input.phone ? { phone: input.phone } : { email: input.email });
    const bidx = sealed.phoneBidx ?? sealed.emailBidx;
    if (!bidx) return undefined;
    const [row] = await this.db
      .select({ account: partyAccounts })
      .from(partyAccounts)
      .innerJoin(parties, eq(parties.id, partyAccounts.partyId))
      .where(and(eq(partyAccounts.companyId, companyId), eq(parties.status, 'active'), eq(sealed.phoneBidx ? parties.phoneBidx : parties.emailBidx, bidx)))
      .orderBy(asc(parties.createdAt))
      .limit(1);
    return row;
  }

  private async consumeInvite(token: string) {
    // Single use: the update is the check. Raw client, the token says which company.
    const [row] = await this.db
      .update(otpCodes)
      .set({ consumedAt: this.clock.now() })
      .where(and(eq(otpCodes.purpose, 'invite'), eq(otpCodes.codeHash, sha256(token)), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, this.clock.now())))
      .returning({ companyId: otpCodes.companyId, partyId: otpCodes.partyId });
    if (!row) throw new AppError('invalid', 'This link has expired. Ask for a new one.');
    return row;
  }

  private async consumeCode(input: VerifyInput) {
    const companyId = await this.companyId(input.company);
    const { bidx } = this.identifier(input);
    const ok = await CompanyContext.run({ companyId }, () =>
      this.tx.withTx(async (tx) => {
        const live = and(eq(otpCodes.companyId, companyId), eq(otpCodes.identifierBidx, bidx), eq(otpCodes.purpose, 'sign-in'), isNull(otpCodes.consumedAt), gt(otpCodes.expiresAt, this.clock.now()));
        // Count the attempt first, and commit it even when the code is wrong.
        const rows = await tx.update(otpCodes).set({ attempts: sql`${otpCodes.attempts} + 1` }).where(and(live, lt(otpCodes.attempts, MAX_ATTEMPTS))).returning();
        const hit = rows.find((r) => r.codeHash === this.hashCode(bidx, input.code ?? ''));
        if (hit) await tx.update(otpCodes).set({ consumedAt: this.clock.now() }).where(eq(otpCodes.id, hit.id));
        return !!hit;
      }),
    );
    if (!ok) throw new AppError('invalid', 'That code is wrong or has expired.');
    return { companyId, partyId: null as string | null };
  }

  // shortcut: parties sharing one phone/email resolve to the one with an account, else the oldest; add a chooser if that bites.
  private async partyFor(tx: Tx, companyId: string, input: VerifyInput) {
    const sealed = sealContact(this.key, input.phone ? { phone: input.phone } : { email: input.email });
    const column = sealed.phoneBidx ? parties.phoneBidx : parties.emailBidx;
    const rows = await tx
      .select({ party: parties, accountId: partyAccounts.id })
      .from(parties)
      .leftJoin(partyAccounts, eq(partyAccounts.partyId, parties.id))
      .where(and(eq(parties.companyId, companyId), eq(parties.status, 'active'), eq(column, (sealed.phoneBidx ?? sealed.emailBidx)!)))
      .orderBy(asc(parties.createdAt));
    const existing = rows.find((r) => r.accountId) ?? findMatch(rows.map((r) => ({ ...r, ...r.party })), sealed);
    if (existing) return existing.party.id;
    const name = input.name?.trim() || `Customer ${this.identifier(input).to.slice(-4)}`;
    const [row] = await tx.insert(parties).values({ companyId, name, ...sealed }).returning({ id: parties.id });
    await tx.insert(partyRoles).values({ companyId, partyId: row!.id, role: 'customer' });
    await this.audit.record({ action: 'create', entity: 'party', entityId: row!.id, entityRef: name, summary: 'Customer signed up', module: 'parties' });
    return row!.id;
  }

  me() {
    const { partyId } = AccountContext.require();
    return this.tx.withTx(async (tx) => {
      const [p] = await tx.select().from(parties).where(partyScope(parties.id));
      const roles = await tx.select({ role: partyRoles.role }).from(partyRoles).where(and(partyScope(partyRoles.partyId), eq(partyRoles.status, 'active')));
      const open = (v: string | null) => (v ? decrypt(this.key, v) : null);
      return { party: { id: partyId, kind: p!.kind, name: p!.name, phone: open(p!.phoneEnc), email: open(p!.emailEnc), language: p!.language }, roles: roles.map((r) => r.role) };
    });
  }

  signOut(sessionId: string) {
    return this.tx.withTx(async (tx) => {
      await tx.update(partySessions).set({ revokedAt: this.clock.now() }).where(and(eq(partySessions.id, sessionId), partyScope(partySessions.partyId)));
    });
  }
}
