import { Body, Controller, Get, HttpCode, Post, Put, Query } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq } from 'drizzle-orm';
import type { z } from 'zod';
import { CommsProviders } from '../comms/comms.providers.js';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { providerCalls, providerSettings } from '../database/schema/payments.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { CurrentUser, PlatformOnly } from '../shared/auth/decorators.js';
import { decrypt, encrypt } from '../shared/auth/secrets.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { PlatformAuditService } from '../shared/platform-audit.js';
import { CompanyContext } from '../shared/tenancy.js';
import { ProviderRegistry } from './provider-registry.js';
import { CAPABILITY } from './provider.types.js';
import { callsQuery, providersQuery, testProviderSchema, upsertProviderSchema } from './providers.schemas.js';

/** Cross-company (platform console): raw client, every query filters by companyId. */
@PlatformOnly()
@Controller('api/platform/v1/providers')
export class ProvidersController {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
    private readonly registry: ProviderRegistry,
    private readonly audit: AuditService,
    private readonly platformAudit: PlatformAuditService,
    private readonly messaging: CommsProviders,
  ) {}

  /** Credential values never leave the server: only which keys are set. */
  @Get()
  async list(@Query({ schema: providersQuery }) { companyId }: z.output<typeof providersQuery>) {
    const rows = await this.db.select().from(providerSettings).where(eq(providerSettings.companyId, companyId));
    return rows.map(({ credentials, ...r }) => ({ ...r, credentialKeys: credentials ? Object.keys(JSON.parse(decrypt(this.config.get('PII_KEY', { infer: true }), credentials))) : [] }));
  }

  @Put()
  @PlatformOnly('platform-owner')
  async upsert(@CurrentUser() me: SessionUser, @Body({ schema: upsertProviderSchema }) body: z.output<typeof upsertProviderSchema>) {
    if (!CAPABILITY[body.provider].includes(body.capability)) throw new AppError('invalid', `${body.provider} does not offer ${body.capability}.`);
    const { credentials, ...set } = body;
    const sealed = credentials && encrypt(this.config.get('PII_KEY', { infer: true }), JSON.stringify(credentials));
    const createdBy = me.impersonating?.platformUserId ?? me.userId;
    const [row] = await this.db
      .insert(providerSettings)
      .values({ ...set, credentials: sealed, createdBy })
      .onConflictDoUpdate({
        target: [providerSettings.companyId, providerSettings.capability, providerSettings.provider],
        set: { mode: set.mode, enabled: set.enabled, ...(sealed && { credentials: sealed }), updatedAt: new Date() },
      })
      .returning({ id: providerSettings.id });
    await CompanyContext.run({ companyId: body.companyId, userId: createdBy }, () =>
      this.audit.record({ action: 'update', entity: 'provider-setting', entityId: row!.id, entityRef: body.provider, summary: `Set ${body.provider} ${body.capability} to ${body.mode}${body.enabled ? '' : ' (off)'}${sealed ? ', new credentials' : ''}` }),
    );
    await this.platformAudit.record({ actorId: createdBy, action: 'update', entity: 'provider-setting', entityId: row!.id, companyId: body.companyId, summary: `Set ${body.provider} ${body.capability} to ${body.mode}${body.enabled ? '' : ' (off)'}${sealed ? ', new credentials' : ''}` });
    return { id: row!.id };
  }

  @Post('test')
  @HttpCode(200)
  async test(@Body({ schema: testProviderSchema }) body: z.output<typeof testProviderSchema>) {
    try {
      // Message providers have no harmless call to make: check that the settings are complete.
      if (body.capability === 'sms' || body.capability === 'email' || body.capability === 'whatsapp') return { ok: true, mode: await this.messaging.check(body.capability, body.companyId) };
      const { adapter, mode } = await this.registry.resolve<{ ping(): Promise<void> }>(body.provider, body.capability, body.companyId, true);
      await adapter.ping();
      return { ok: true, mode };
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : 'Failed' };
    }
  }

  @Get('calls')
  calls(@Query({ schema: callsQuery }) q: z.output<typeof callsQuery>) {
    return this.db
      .select()
      .from(providerCalls)
      .where(and(eq(providerCalls.companyId, q.companyId), q.provider ? eq(providerCalls.provider, q.provider) : undefined))
      .orderBy(desc(providerCalls.id))
      .limit(q.limit);
  }
}
