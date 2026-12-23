import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ModuleRef } from '@nestjs/core';
import { InjectDrizzle } from '@nestjs/drizzle';
import { Mailer, MailEvents, ResendTransport, SmtpTransport, type MailTransport } from '@nestjs/mail';
import { and, desc, eq, inArray } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { providerSettings } from '../database/schema/payments.js';
import { AfricasTalkingSms, MailerEmail, PindoSms, SimulatorProvider, WhatsAppCloud, type SmsProvider } from '../providers/comms/providers.js';
import { decrypt } from '../shared/auth/secrets.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { Channel } from './comms.rules.js';

type Outside = Exclude<Channel, 'in-app'>;
const NEEDS: Record<string, string[]> = { africastalking: ['username', 'apiKey'], pindo: ['token'], whatsapp: ['token', 'phoneNumberId'], smtp: ['host', 'from'], resend: ['apiKey', 'from'] };

/**
 * Each company's SMS, email and WhatsApp provider, from its provider settings. Without one (or in `sim` mode)
 * messages are simulated, which production refuses; email then uses the app's own transport.
 */
@Injectable()
export class CommsProviders {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
    private readonly mailer: Mailer,
    private readonly moduleRef: ModuleRef,
  ) {}

  private async settings(channel: Outside, companyId = CompanyContext.get()?.companyId) {
    if (!companyId) return undefined;
    const [row] = await this.db
      .select()
      .from(providerSettings)
      .where(and(eq(providerSettings.companyId, companyId), inArray(providerSettings.capability, [channel]), eq(providerSettings.enabled, true)))
      .orderBy(desc(providerSettings.updatedAt))
      .limit(1);
    if (!row || row.mode === 'sim') return undefined;
    const credentials: Record<string, string> = row.credentials ? JSON.parse(decrypt(this.config.get('PII_KEY', { infer: true }), row.credentials)) : {};
    const missing = (NEEDS[row.provider] ?? []).filter((k) => !credentials[k]);
    if (missing.length) throw new AppError('network', `${row.provider} is missing: ${missing.join(', ')}.`);
    return { provider: row.provider, mode: row.mode, c: credentials };
  }

  private email(transport: MailTransport, name: string, from: string): SmsProvider {
    const mailer = new Mailer({ transport, from }, transport, this.moduleRef.get(MailEvents, { strict: false }), this.moduleRef);
    return { name, send: (m) => new MailerEmail(mailer).send(m) };
  }

  async for(channel: Outside, companyId?: string): Promise<SmsProvider> {
    const s = await this.settings(channel, companyId);
    const env = this.config.get('NODE_ENV', { infer: true });
    if (!s) {
      if (channel !== 'email') return new SimulatorProvider(env);
      return new MailerEmail(this.mailer);
    }
    const c = s.c;
    switch (s.provider) {
      case 'africastalking':
        return new AfricasTalkingSms({ username: c.username!, apiKey: c.apiKey!, sender: c.sender });
      case 'pindo':
        return new PindoSms({ token: c.token!, sender: c.sender });
      case 'whatsapp':
        return new WhatsAppCloud({ token: c.token!, phoneNumberId: c.phoneNumberId! });
      case 'smtp':
        return this.email(new SmtpTransport({ host: c.host, port: Number(c.port) || 587, secure: c.port === '465', ...(c.user && { auth: { user: c.user, pass: c.password ?? '' } }) }), 'smtp', c.from!);
      case 'resend':
        return this.email(new ResendTransport({ apiKey: c.apiKey! }), 'resend', c.from!);
      default:
        throw new AppError('network', `Unknown message provider ${s.provider}.`);
    }
  }

  /** Throws when the company's settings are incomplete; returns the mode otherwise. */
  async check(channel: Outside, companyId: string) {
    return (await this.settings(channel, companyId))?.mode ?? 'sim';
  }
}
