import { PasskeyError, PasskeyService, PasswordHasher, type PasskeyAuthenticationResponse, type PasskeyRegistrationResponse, type PasskeyRequest } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gt, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { TxService } from '../../database/tx.service.js';
import { companies, parties, partyAccounts, partySessions } from '../../database/schema/index.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { AccountContext, partyScope } from './account.context.js';
import { AccountService, type Identifier, type Meta } from './account.service.js';

export const MAX_PASSWORD_TRIES = 5;
const LOCK_MS = 5_000; // a short pause after repeated misses
const WRONG = 'That phone or email and password do not match.';

/** The optional extras of a party account: password, passkeys and the devices signed in. */
@Injectable()
export class AccountSecurityService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly hasher: PasswordHasher,
    private readonly passkeys: PasskeyService,
    private readonly accounts: AccountService,
  ) {}

  /** The signed-in party's account row. */
  private account() {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(partyAccounts).where(partyScope(partyAccounts.partyId));
      return row!;
    });
  }

  async security(sessionId: string) {
    const a = await this.account();
    const sessions = await this.tx.withTx((tx) =>
      tx
        .select()
        .from(partySessions)
        .where(and(partyScope(partySessions.partyId), isNull(partySessions.revokedAt), gt(partySessions.expiresAt, this.clock.now())))
        .orderBy(desc(partySessions.createdAt)),
    );
    const devices = new Map<string, { id: string; userAgent: string; lastSignInAt: Date; current: boolean }>();
    for (const s of sessions) {
      const id = s.deviceHash ?? s.id;
      const seen = devices.get(id);
      if (seen) seen.current ||= s.id === sessionId;
      else devices.set(id, { id, userAgent: s.userAgent ?? '', lastSignInAt: s.createdAt, current: s.id === sessionId });
    }
    return {
      hasPassword: !!a.passwordHash,
      passkeys: (await this.passkeys.listPasskeys(a.id)).map((p) => ({ id: p.id, createdAt: p.createdAt, lastUsedAt: p.lastUsedAt })),
      devices: [...devices.values()],
    };
  }

  /** Signs the device out: every session it holds ends. */
  forgetDevice(id: string) {
    return this.tx.withTx(async (tx) => {
      await tx.update(partySessions).set({ revokedAt: this.clock.now() }).where(and(partyScope(partySessions.partyId), sql`coalesce(${partySessions.deviceHash}, ${partySessions.id}::text) = ${id}`));
    });
  }

  /** `null` removes it: codes always keep working. */
  async setPassword(password: string | null) {
    const passwordHash = password === null ? null : await this.hasher.hash(password);
    await this.tx.withTx(async (tx) => {
      await tx.update(partyAccounts).set({ passwordHash, failedSignIns: 0, lockedUntil: null }).where(partyScope(partyAccounts.partyId));
      await this.audit.record({ action: 'update', entity: 'party', entityId: AccountContext.require().partyId, summary: password === null ? 'Removed the account password' : 'Set an account password', module: 'parties' });
    });
  }

  async signInWithPassword(input: Identifier & { password: string }, meta: Meta) {
    const found = await this.accounts.findByIdentifier(input);
    const locked = found?.account.lockedUntil && found.account.lockedUntil > this.clock.now();
    // Always verify, against a dummy hash when there is nothing to check, so timing reveals nothing.
    const ok = await this.hasher.verify(input.password, locked ? undefined : found?.account.passwordHash);
    if (!found || locked || !ok) {
      if (found && !locked) {
        const fails = found.account.failedSignIns + 1;
        await this.db
          .update(partyAccounts)
          .set(fails >= MAX_PASSWORD_TRIES ? { failedSignIns: 0, lockedUntil: new Date(this.clock.now().getTime() + LOCK_MS) } : { failedSignIns: sql`${partyAccounts.failedSignIns} + 1` })
          .where(eq(partyAccounts.id, found.account.id));
      }
      throw new AppError('invalid', locked ? 'Too many tries. Wait a few seconds and try again.' : WRONG);
    }
    return this.accounts.openSession(found.account.companyId, found.account.partyId, meta);
  }

  registrationOptions(name: string) {
    return this.account().then((a) => this.passkeys.registrationOptions({ id: a.id, name }));
  }

  async register(response: PasskeyRegistrationResponse) {
    const a = await this.account();
    try {
      const saved = await this.passkeys.verifyRegistration(a.id, response);
      return { id: saved.id };
    } catch (e) {
      if (e instanceof PasskeyError) throw new AppError('invalid', 'That passkey could not be added. Try again.');
      throw e;
    }
  }

  async removePasskey(id: string) {
    if (!(await this.passkeys.removePasskey((await this.account()).id, id))) throw new AppError('not-found', 'Passkey not found.');
  }

  authenticationOptions() {
    return this.passkeys.authenticationOptions();
  }

  async signInWithPasskey(response: PasskeyAuthenticationResponse, request: PasskeyRequest, meta: Meta) {
    const found = await this.passkeys.verifyAuthentication(response, { request });
    const [row] = found
      ? await this.db
          .select({ account: partyAccounts })
          .from(partyAccounts)
          .innerJoin(parties, eq(parties.id, partyAccounts.partyId))
          .innerJoin(companies, eq(companies.id, partyAccounts.companyId))
          .where(and(eq(partyAccounts.id, found.userId), eq(parties.status, 'active'), eq(companies.status, 'active')))
      : [];
    if (!row) throw new AppError('invalid', 'That passkey was not accepted.');
    return CompanyContext.run({ companyId: row.account.companyId }, () => this.accounts.openSession(row.account.companyId, row.account.partyId, meta));
  }
}
