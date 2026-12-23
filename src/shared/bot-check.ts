import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { AppError } from './errors.js';

export const TURNSTILE_HEADER = 'x-turnstile-token';
/** Anonymous writes that bots go for: the waiting room, seat holds and orders. */
const PROTECTED = /^\/api\/public\/v1\/(queue\/|checkout\/(hold|orders)$)/;
export const isProtected = (method: string, url: string) => method === 'POST' && PROTECTED.test(url.split('?')[0]!);

const VERIFY_URL = 'https://challenges.cloudflare.com/turnstile/v0/siteverify';

/**
 * Cloudflare Turnstile. Without TURNSTILE_SECRET the simulator passes everything except the token
 * "bot", and refuses in production like every other simulator.
 */
export async function verifyBotToken(secret: string | undefined, production: boolean, token: string, ip?: string, post: typeof fetch = fetch): Promise<boolean> {
  if (!secret) return !production && token !== 'bot';
  if (!token || token.length > 2048) return false;
  const res = await post(VERIFY_URL, { method: 'POST', body: new URLSearchParams({ secret, response: token, ...(ip && { remoteip: ip }) }), signal: AbortSignal.timeout(5_000) }).catch(() => undefined);
  if (!res?.ok) throw new AppError('network', "We couldn't check that you're a person. Try again.");
  return ((await res.json()) as { success?: boolean }).success === true;
}

@Injectable()
export class BotGuard implements CanActivate {
  constructor(private readonly config: ConfigService<Env, true>) {}

  async canActivate(context: ExecutionContext) {
    const req = context.switchToHttp().getRequest();
    if (!isProtected(req.method, req.url ?? '')) return true;
    const ok = await verifyBotToken(
      this.config.get('TURNSTILE_SECRET', { infer: true }),
      this.config.get('NODE_ENV', { infer: true }) === 'production',
      String(req.headers[TURNSTILE_HEADER] ?? ''),
      req.ip,
    );
    if (!ok) throw new AppError('forbidden', "We couldn't check that you're a person. Reload and try again.");
    return true;
  }
}
