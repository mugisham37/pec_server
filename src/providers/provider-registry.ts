import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { ResilienceService, type ResiliencePolicy } from '@nestjs/resilience';
import { and, eq } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { providerCalls, providerSettings } from '../database/schema/payments.js';
import { decrypt, hmac } from '../shared/auth/secrets.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import { AirtelProvider } from './airtel.js';
import { FlutterwaveProvider } from './flutterwave.js';
import { MomoProvider } from './momo.js';
import type { Capability, Credentials, FiscalProvider, Mode, PaymentProvider, ProviderName, TinLookup } from './provider.types.js';
import { RraProvider } from './rra.js';
import { SimulatorProvider } from './simulator.js';

export type Resolved<T> = { adapter: T; mode: Mode };
const LOCAL = new Set(['verifyWebhook', 'sign']);

/** Picks each company's provider from its settings. Every outside call gets a circuit breaker and a log row. */
@Injectable()
export class ProviderRegistry {
  private readonly policies = new Map<string, ResiliencePolicy>();

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly config: ConfigService<Env, true>,
    private readonly resilience: ResilienceService,
  ) {}

  payment(name: ProviderName, companyId?: string) {
    return this.resolve<PaymentProvider>(name, name === 'flutterwave' ? 'card' : 'mobile-money', companyId);
  }
  async fiscal(companyId?: string) {
    return (await this.resolve<FiscalProvider>('rra', 'fiscal', companyId)).adapter;
  }
  async tin(companyId?: string) {
    return (await this.resolve<TinLookup>('rra', 'tin', companyId)).adapter;
  }

  simulator(credentials: Credentials = {}) {
    return new SimulatorProvider(hmac(this.config.get('PII_KEY', { infer: true }), 'simulator'), credentials);
  }

  /** `evenDisabled`: the platform console tests settings before switching them on. */
  async resolve<T extends object>(name: ProviderName, capability: Capability, companyId = CompanyContext.get()?.companyId, evenDisabled = false): Promise<Resolved<T>> {
    const [row] = companyId
      ? await this.db
          .select()
          .from(providerSettings)
          .where(and(eq(providerSettings.companyId, companyId), eq(providerSettings.capability, capability), eq(providerSettings.provider, name)))
      : [];
    const production = this.config.get('NODE_ENV', { infer: true }) === 'production';
    if (row && !row.enabled && !evenDisabled) throw new AppError('network', `${name} is switched off.`);
    const mode: Mode = row?.mode ?? 'sim';
    // A simulator must never pretend that money moved in production.
    if (production && mode === 'sim') throw new AppError('network', `${name} is not configured.`);
    const c: Credentials = row?.credentials ? JSON.parse(decrypt(this.config.get('PII_KEY', { infer: true }), row.credentials)) : {};
    const adapter =
      mode === 'sim' ? this.simulator(c) : name === 'momo' ? new MomoProvider(c, mode) : name === 'airtel' ? new AirtelProvider(c, mode) : name === 'flutterwave' ? new FlutterwaveProvider(c) : new RraProvider(c);
    return { adapter: this.guard(adapter as T, name, companyId), mode };
  }

  private guard<T extends object>(adapter: T, provider: ProviderName, companyId?: string): T {
    let policy = this.policies.get(provider);
    if (!policy) {
      // No retry: money calls must not repeat blindly; the outbox retries with the same reference.
      policy = this.resilience.create({ timeout: '15s', retry: false, circuitBreaker: { minimumCalls: 5, openDuration: '30s' } }, `provider:${provider}`);
      this.policies.set(provider, policy);
    }
    return new Proxy(adapter, {
      get: (target, key) => {
        const value = Reflect.get(target, key);
        if (typeof value !== 'function') return value;
        if (LOCAL.has(String(key))) return value.bind(target);
        return async (...args: unknown[]) => {
          const started = Date.now();
          const first = args[0] as { reference?: string } | string | undefined;
          const reference = typeof first === 'string' ? first : first?.reference;
          let error: string | undefined;
          try {
            return await policy.execute(() => value.apply(target, args) as Promise<unknown>);
          } catch (e) {
            error = e instanceof Error ? e.message.slice(0, 300) : String(e);
            throw e;
          } finally {
            // Raw client: the log survives a rolled-back business transaction.
            if (companyId) {
              await this.db
                .insert(providerCalls)
                .values({ companyId, provider, operation: String(key), ok: !error, ms: Date.now() - started, error, reference })
                .catch(() => {});
            }
          }
        };
      },
    });
  }
}
