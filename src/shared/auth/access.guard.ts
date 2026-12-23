import { timingSafeEqual } from 'node:crypto';
import { Injectable, type CanActivate, type ExecutionContext } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Reflector } from '@nestjs/core';
import { AuthenticationGuard } from '@nestjs/authentication';
import type { Env } from '../../config/env.js';
import { check } from '../../domain/permissions.js';
import { Clock } from '../clock.js';
import { featureOfPath, FeatureService, isFeature } from '../features.js';
import { AppError } from '../errors.js';
import { ACCESS, type Access } from './decorators.js';
import { hmac } from './secrets.js';
import { mfaRequired, toPermissionUser, type SessionUser } from './session-user.js';

export const CSRF_HEADER = 'x-csrf-token';
export const CSRF_COOKIE = 'pec_csrf';
const SAFE = new Set(['GET', 'HEAD', 'OPTIONS']);

const same = (a: string, b: string) => a.length === b.length && timingSafeEqual(Buffer.from(a), Buffer.from(b));

/** Runs after AuthenticationGuard. Deny by default: a route without access metadata is closed. */
@Injectable()
export class AccessGuard implements CanActivate {
  constructor(
    private readonly reflector: Reflector,
    private readonly config: ConfigService<Env, true>,
    private readonly clock: Clock,
    private readonly authentication: AuthenticationGuard,
    private readonly features: FeatureService,
  ) {}

  async canActivate(context: ExecutionContext): Promise<boolean> {
    const access = this.reflector.getAllAndOverride<Access>(ACCESS, [context.getHandler(), context.getClass()]);
    // Account routes have their own guard (parties/account/account.guard.ts); no staff session applies.
    if (access?.kind === 'public' || access?.kind === 'account') return true;
    if (!access) throw new AppError('forbidden', 'This route declares no permission.');

    const req = context.switchToHttp().getRequest();
    // APP_GUARD order across modules isn't guaranteed: authenticate here so req.user is always set first.
    if (req.user === undefined) await this.authentication.canActivate(context);
    if (!req.user || !req.session) throw new AppError('forbidden', 'Sign in first.');
    const user: SessionUser = { ...req.user, mfa: req.session.mfa === 'verified' };
    const unsafe = !SAFE.has(req.method);
    if (unsafe) {
      const expected = hmac(this.config.get('CSRF_SECRET', { infer: true }), req.session.id);
      if (!same(String(req.headers[CSRF_HEADER] ?? ''), expected)) throw new AppError('forbidden', 'Missing or wrong CSRF token. Reload and try again.');
    }
    this.authorize(access, user, unsafe);
    const feature = access.kind === 'can' ? (isFeature(access.module) ? access.module : undefined) : access.kind === 'signed-in' ? featureOfPath(req.url ?? '')?.feature : undefined;
    if (feature && user.companyId) await this.features.assert(user.companyId, feature);
    req.sessionUser = user;
    return true;
  }

  private authorize(access: Exclude<Access, { kind: 'public' | 'account' }>, user: SessionUser, unsafe: boolean) {
    if (access.kind === 'platform') {
      if (!user.platformRole || !access.roles.includes(user.platformRole)) throw new AppError('forbidden', 'Platform access only.');
      if (!user.mfa) throw new AppError('forbidden', 'Platform access needs 2-step verification.');
      return;
    }
    if (user.platformRole && !user.impersonating && !access.platform) throw new AppError('forbidden', 'No company in this session.');
    if (user.impersonating?.readOnly && unsafe) throw new AppError('forbidden', 'This impersonation is read-only.');
    if (!access.beforeMfa && !user.mfa && mfaRequired(user)) throw new AppError('forbidden', 'Set up 2-step verification to continue.');
    if (access.kind === 'can') {
      const result = check(toPermissionUser(user), access.module, access.action, { asOf: this.clock.today(), grants: user.permissions });
      if (!result.ok) throw new AppError('forbidden', `You can't do that (${result.reason}).`);
    }
  }
}
