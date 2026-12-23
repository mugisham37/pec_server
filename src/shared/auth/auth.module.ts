import { AuthenticationModule } from '@nestjs/authentication';
import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { APP_GUARD, APP_INTERCEPTOR } from '@nestjs/core';
import type { Env } from '../../config/env.js';
import { AccessGuard } from './access.guard.js';
import { AuthStore } from './auth.store.js';
import { CompanyContextInterceptor } from './company-context.interceptor.js';
import { SessionAuth } from './session-auth.js';

/** Import once, in AppModule, before feature modules. Guards run in order: authentication, then AccessGuard. */
@Module({
  imports: [
    AuthenticationModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        session: {
          cookieName: 'pec_session',
          idleTtl: '12h',
          absoluteTtl: '30d',
          cookie: { secure: true, sameSite: 'lax' as const },
          trustedOrigins: [...new Set([config.get('APP_ORIGIN', { infer: true }), ...config.get('CORS_ORIGINS', { infer: true })])],
          metadata: (req) => ({ ip: req.ip, userAgent: String(req.headers['user-agent'] ?? '').slice(0, 300) }),
        },
        // Passkeys are offered to party accounts only (parties/account/security.service.ts).
        passkey: { rpId: new URL(config.get('SITE_ORIGIN', { infer: true })).hostname, rpName: 'PEC', origins: [config.get('SITE_ORIGIN', { infer: true })] },
        mfa: { issuer: 'PEC', pendingTtl: '5m', recoveryCodes: 10, encryption: { keys: [config.get('PII_KEY', { infer: true })] } },
      }),
    }),
  ],
  providers: [
    AuthStore,
    SessionAuth,
    { provide: APP_GUARD, useClass: AccessGuard },
    { provide: APP_INTERCEPTOR, useClass: CompanyContextInterceptor },
  ],
})
export class AuthModule {}
