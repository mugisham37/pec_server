import { Public as SkipAuthentication } from '@nestjs/authentication';
import { applyDecorators, createParamDecorator, SetMetadata, type ExecutionContext } from '@nestjs/common';
import type { Action, Module } from '../../domain/permissions.js';
import type { PlatformRole, SessionUser } from './session-user.js';

export const ACCESS = 'pec:access';

export type AccessOptions = {
  /** Reachable by a role that must use 2FA but has not set it up yet (enrolment routes). */
  beforeMfa?: boolean;
  /** Also reachable by a platform user that is not impersonating. */
  platform?: boolean;
};
export type Access =
  | { kind: 'public' }
  | { kind: 'account' }
  | ({ kind: 'signed-in' } & AccessOptions)
  | ({ kind: 'can'; module: Module; action: Action } & AccessOptions)
  | { kind: 'platform'; roles: PlatformRole[] };

const access = (value: Access) => SetMetadata(ACCESS, value);

export const Public = () => applyDecorators(SkipAuthentication(), access({ kind: 'public' }));
/** `/api/account/v1/*`: a signed-in party (AccountGuard). The staff guards skip it. */
export const AccountRoute = () => applyDecorators(SkipAuthentication(), access({ kind: 'account' }));
/** Matrix check. Record-level rules (department, owner, amount) still need `assertCan` in the service. */
export const Can = (module: Module, action: Action, opts: AccessOptions = {}) => access({ kind: 'can', module, action, ...opts });
/** Any signed-in company user acting on their own data. */
export const SignedIn = (opts: AccessOptions = {}) => access({ kind: 'signed-in', ...opts });
/** `/platform/*`: a platform role with a verified second factor. No roles = both. */
export const PlatformOnly = (...roles: PlatformRole[]) =>
  access({ kind: 'platform', roles: roles.length ? roles : ['platform-owner', 'platform-support'] });

export const CurrentUser = createParamDecorator((_: unknown, ctx: ExecutionContext): SessionUser => ctx.switchToHttp().getRequest().sessionUser);
/** Id of the current session row key (hashed token). */
export const SessionId = createParamDecorator((_: unknown, ctx: ExecutionContext): string => ctx.switchToHttp().getRequest().session.id);
