import { Body, Controller, Get, HttpCode, Post, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { AccountRoute, Public } from '../../shared/auth/decorators.js';
import { AppError } from '../../shared/errors.js';
import { ACCOUNT_COOKIE, ACCOUNT_CSRF_COOKIE, accountCsrf, type AccountPrincipal } from './account.guard.js';
import { AccountService, SESSION_MS } from './account.service.js';

const identifier = z.object({ phone: z.string().max(20).optional(), email: z.string().max(254).optional(), company: z.string().max(80).optional() });
const verifyBody = identifier.extend({ code: z.string().regex(/^\d{6}$/).optional(), token: z.string().max(100).optional(), name: z.string().trim().min(2).max(120).optional() });

type Req_ = IncomingMessage & { ip?: string; party?: AccountPrincipal };

@Controller('api/account/v1')
export class AccountController {
  constructor(
    private readonly accounts: AccountService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** Before there is a session there is no CSRF token: refuse writes from other sites. */
  private meta(req: Req_) {
    const origin = req.headers.origin;
    const allowed = [this.config.get('APP_ORIGIN', { infer: true }), ...this.config.get('CORS_ORIGINS', { infer: true })];
    if (origin && !allowed.includes(origin)) throw new AppError('forbidden', 'Request from an unknown site.');
    return { ip: req.ip ?? req.socket.remoteAddress, userAgent: req.headers['user-agent'] };
  }

  private cookies(res: ServerResponse, token: string, csrf: string, maxAge: number) {
    const tail = `Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
    res.setHeader('set-cookie', [`${ACCOUNT_COOKIE}=${token}; HttpOnly; ${tail}`, `${ACCOUNT_CSRF_COOKIE}=${csrf}; ${tail}`]);
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('auth/request-code')
  @HttpCode(200)
  requestCode(@Body({ schema: identifier }) body: z.output<typeof identifier>, @Req() req: Req_) {
    return this.accounts.requestCode(body, this.meta(req));
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  @Post('auth/verify-code')
  @HttpCode(200)
  async verifyCode(@Body({ schema: verifyBody }) body: z.output<typeof verifyBody>, @Req() req: Req_, @Res({ passthrough: true }) res: ServerResponse) {
    const { token, sessionId, partyId } = await this.accounts.verify(body, this.meta(req));
    const csrf = accountCsrf(this.config.get('CSRF_SECRET', { infer: true }), sessionId);
    this.cookies(res, token, csrf, SESSION_MS / 1000);
    return { partyId, csrfToken: csrf };
  }

  @AccountRoute()
  @Post('auth/sign-out')
  @HttpCode(204)
  async signOut(@Req() req: Req_, @Res({ passthrough: true }) res: ServerResponse) {
    await this.accounts.signOut(req.party!.sessionId);
    this.cookies(res, '', '', 0);
  }

  @AccountRoute()
  @Get('auth/me')
  me() {
    return this.accounts.me();
  }
}
