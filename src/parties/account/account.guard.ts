import { timingSafeEqual } from 'node:crypto';
import { Injectable, type CallHandler, type CanActivate, type ExecutionContext, type NestInterceptor } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, gt, isNull, ne } from 'drizzle-orm';
import { Observable } from 'rxjs';
import type { Env } from '../../config/env.js';
import type { Database } from '../../database/database.module.js';
import { companies, parties, partyAccounts, partySessions } from '../../database/schema/index.js';
import { Clock } from '../../shared/clock.js';
import { ACCESS, type Access } from '../../shared/auth/decorators.js';
import { hmac, sha256 } from '../../shared/auth/secrets.js';
import { AppError } from '../../shared/errors.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { AccountContext } from './account.context.js';

export const ACCOUNT_COOKIE = 'pec_account';
export const ACCOUNT_CSRF_COOKIE = 'pec_account_csrf';
export const accountCsrf = (secret: string, sessionId: string) => hmac(secret, `account:${sessionId}`);
export type AccountPrincipal = AccountContext & { accountId: string; sessionId: string };

export const readCookie = (header: string | undefined, name: string) =>
  header?.split(';').map((c) => c.trim()).find((c) => c.startsWith(`${name}=`))?.slice(name.length + 1);

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Global, acts only on `@AccountRoute()`: party session cookie + CSRF header, sets `req.party`. */
@Injectable()
export class AccountGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService<Env, true>,
    private readonly clock: Clock,
    @InjectDrizzle() private readonly db: Database,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = this.reflector.getAllAndOverride<Access>(ACCESS, [context.getHandler(), context.getClass()]);
    if (access?.kind !== 'account') return true;
    const req = context.switchToHttp().getRequest();
    const token = readCookie(req.headers.cookie, ACCOUNT_COOKIE);
    const found = token ? await this.session(sha256(token)) : undefined;
    if (!found) throw new AppError('forbidden', 'Sign in first.');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method)) {
      const expected = accountCsrf(this.config.get('CSRF_SECRET', { infer: true }), found.sessionId);
      if (!same(String(req.headers['x-csrf-token'] ?? ''), expected)) throw new AppError('forbidden', 'Missing or wrong CSRF token. Reload and try again.');
    }
    req.party = found;
    return true;
  }

  /** Cross-company lookup (the token says which company), so it uses the raw client. */
  protected async session(tokenHash: string): Promise<AccountPrincipal | undefined> {
    const [row] = await this.db
      .select({ sessionId: partySessions.id, accountId: partySessions.accountId, partyId: partySessions.partyId, companyId: partySessions.companyId })
      .from(partySessions)
      .innerJoin(partyAccounts, eq(partyAccounts.id, partySessions.accountId))
      .innerJoin(parties, eq(parties.id, partySessions.partyId))
      .innerJoin(companies, eq(companies.id, partySessions.companyId))
      .where(
        and(
          eq(partySessions.tokenHash, tokenHash),
          isNull(partySessions.revokedAt),
          gt(partySessions.expiresAt, this.clock.now()),
          ne(partyAccounts.status, 'disabled'),
          eq(parties.status, 'active'),
          eq(companies.status, 'active'),
        ),
      );
    return row;
  }
}

@Injectable()
export class AccountInterceptor implements NestInterceptor {
  intercept(context: ExecutionContext, next: CallHandler) {
    const party: AccountPrincipal | undefined = context.switchToHttp().getRequest().party;
    if (!party) return next.handle();
    const { companyId, partyId } = party;
    return new Observable((subscriber) =>
      CompanyContext.run({ companyId }, () => AccountContext.run({ companyId, partyId }, () => next.handle().subscribe(subscriber))),
    );
  }
}
