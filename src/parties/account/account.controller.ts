import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Req, Res } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { IncomingMessage, ServerResponse } from 'node:http';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import { AccountRoute, Public } from '../../shared/auth/decorators.js';
import { AppError } from '../../shared/errors.js';
import { ACCOUNT_COOKIE, ACCOUNT_CSRF_COOKIE, accountCsrf, readCookie, type AccountPrincipal } from './account.guard.js';
import { AccountSecurityService } from './security.service.js';
import { AccountService, SESSION_MS } from './account.service.js';

const identifier = z.object({ phone: z.string().max(20).optional(), email: z.string().max(254).optional(), company: z.string().max(80).optional(), language: z.enum(['en', 'rw', 'fr']).optional() });
const verifyBody = identifier.extend({ code: z.string().regex(/^\d{6}$/).optional(), token: z.string().max(100).optional(), name: z.string().trim().min(2).max(120).optional() });

const passwordSignIn = identifier.extend({ password: z.string().min(1).max(200) });
const passwordBody = z.object({ password: z.string().min(10, 'Use at least 10 characters.').max(200).nullable() });
/** The browser's `PublicKeyCredential.toJSON()`; the passkey service checks every field. */
const passkeyBody = z.object({ response: z.object({ id: z.string().max(1400), rawId: z.string().max(1400), type: z.literal('public-key'), response: z.record(z.string(), z.unknown()) }) });

const DEVICE_COOKIE = 'pec_device';
type Req_ = IncomingMessage & { ip?: string; party?: AccountPrincipal };

@Controller('api/account/v1')
export class AccountController {
  constructor(
    private readonly accounts: AccountService,
    private readonly config: ConfigService<Env, true>,
    private readonly security: AccountSecurityService,
  ) {}

  /** Before there is a session there is no CSRF token: refuse writes from other sites. */
  private meta(req: Req_) {
    const origin = req.headers.origin;
    const allowed = [this.config.get('APP_ORIGIN', { infer: true }), ...this.config.get('CORS_ORIGINS', { infer: true })];
    if (origin && !allowed.includes(origin)) throw new AppError('forbidden', 'Request from an unknown site.');
    return { ip: req.ip ?? req.socket.remoteAddress, userAgent: req.headers['user-agent'], device: readCookie(req.headers.cookie, DEVICE_COOKIE) };
  }

  private cookies(res: ServerResponse, token: string, csrf: string, maxAge: number, device?: string) {
    const tail = `Path=/; Max-Age=${maxAge}; Secure; SameSite=Lax`;
    const set = [`${ACCOUNT_COOKIE}=${token}; HttpOnly; ${tail}`, `${ACCOUNT_CSRF_COOKIE}=${csrf}; ${tail}`];
    // The device cookie outlives sessions and sign-out: it is how a returning browser is recognised.
    if (device) set.push(`${DEVICE_COOKIE}=${device}; HttpOnly; Path=/; Max-Age=${365 * 86_400}; Secure; SameSite=Lax`);
    // Appended: a passkey check may already have set its own cookie.
    res.appendHeader('set-cookie', set);
  }

  private signedIn(res: ServerResponse, { token, sessionId, partyId, device }: { token: string; sessionId: string; partyId: string; device: string }) {
    const csrf = accountCsrf(this.config.get('CSRF_SECRET', { infer: true }), sessionId);
    this.cookies(res, token, csrf, SESSION_MS / 1000, device);
    return { partyId, csrfToken: csrf };
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Post('auth/request-code')
  @HttpCode(200)
  requestCode(@Body({ schema: identifier }) body: z.output<typeof identifier>, @Req() req: Req_) {
    return this.accounts.requestCode(body, this.meta(req));
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Post('auth/verify-code')
  @HttpCode(200)
  async verifyCode(@Body({ schema: verifyBody }) body: z.output<typeof verifyBody>, @Req() req: Req_, @Res({ passthrough: true }) res: ServerResponse) {
    return this.signedIn(res, await this.accounts.verify(body, this.meta(req)));
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Post('auth/password-sign-in')
  @HttpCode(200)
  async passwordSignIn(@Body({ schema: passwordSignIn }) body: z.output<typeof passwordSignIn>, @Req() req: Req_, @Res({ passthrough: true }) res: ServerResponse) {
    return this.signedIn(res, await this.security.signInWithPassword(body, this.meta(req)));
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Post('auth/passkey/options')
  @HttpCode(200)
  passkeyOptions(@Req() req: Req_) {
    this.meta(req);
    return this.security.authenticationOptions();
  }

  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 60 } })
  @Post('auth/passkey/sign-in')
  @HttpCode(200)
  async passkeySignIn(@Body({ schema: passkeyBody }) body: z.output<typeof passkeyBody>, @Req() req: Req_, @Res({ passthrough: true }) res: ServerResponse) {
    const meta = this.meta(req);
    return this.signedIn(res, await this.security.signInWithPasskey(body.response as never, req, meta));
  }

  @AccountRoute()
  @Get('auth/security')
  securityOf(@Req() req: Req_) {
    return this.security.security(req.party!.sessionId);
  }

  @AccountRoute()
  @Put('auth/password')
  @HttpCode(204)
  async setPassword(@Body({ schema: passwordBody }) body: z.output<typeof passwordBody>) {
    await this.security.setPassword(body.password);
  }

  @AccountRoute()
  @Post('auth/devices/:id/forget')
  @HttpCode(204)
  async forget(@Param('id', { schema: z.string().max(100) }) id: string) {
    await this.security.forgetDevice(id);
  }

  @AccountRoute()
  @Post('auth/passkeys/options')
  @HttpCode(200)
  async registrationOptions() {
    return this.security.registrationOptions((await this.accounts.me()).party.name);
  }

  @AccountRoute()
  @Post('auth/passkeys')
  register(@Body({ schema: passkeyBody }) body: z.output<typeof passkeyBody>) {
    return this.security.register(body.response as never);
  }

  @AccountRoute()
  @Delete('auth/passkeys/:id')
  @HttpCode(204)
  async removePasskey(@Param('id', { schema: z.string().max(400) }) id: string) {
    await this.security.removePasskey(id);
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
