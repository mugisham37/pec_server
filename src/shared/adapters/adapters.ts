import type { Provider, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ResilienceService } from '@nestjs/resilience';
import type { Env } from '../../config/env.js';
import { AppError } from '../errors.js';
import type { Money } from '../money.js';

/*
 * Outside providers. Each abstract class is also the injection token: `constructor(momo: MomoAdapter)`.
 * Never call them inside a database transaction.
 */
export abstract class EbmAdapter {
  abstract issueInvoice(invoice: { reference: string; buyerTin?: string; total: Money; vat: Money }): Promise<{ ebmNumber: string; issuedAt: Date }>;
  abstract verifyReceipt(ebmNumber: string): Promise<{ valid: boolean }>;
}
export abstract class TinLookupAdapter {
  abstract lookup(tin: string): Promise<{ name: string; vatRegistered: boolean } | null>;
}
export type BankFeedLine = { externalId: string; date: string; description: string; amount: Money; direction: 'in' | 'out' };
export abstract class BankFeedAdapter {
  abstract fetch(accountNumber: string, from: string, to: string): Promise<BankFeedLine[]>;
}
export type ReceiptRead = { vendor?: string; amount?: Money; vat?: Money; date?: string; tin?: string; ebmNumber?: string; confidence: number };
export abstract class OcrAdapter {
  abstract readReceipt(file: Uint8Array, mime: string): Promise<ReceiptRead>;
}

// Dev mocks. Money, EBM and TIN providers live in src/providers.
const bank: BankFeedAdapter = { fetch: async () => [] };
const ocr: OcrAdapter = { readReceipt: async () => ({ confidence: 0 }) };

/** Timeout + circuit breaker on every method. No automatic retry: money calls must not repeat blindly. */
function adapter<T extends object>(token: abstract new () => T, mock: T, retry = false): Provider {
  return {
    provide: token as unknown as Type<T>,
    inject: [ResilienceService, ConfigService],
    useFactory: (resilience: ResilienceService, config: ConfigService<Env, true>) => {
      const production = config.get('NODE_ENV', { infer: true }) === 'production';
      const policy = resilience.create(
        { timeout: '10s', retry: retry ? 2 : false, circuitBreaker: { minimumCalls: 5, openDuration: '30s' } },
        token.name,
      );
      return Object.fromEntries(
        Object.entries(mock).map(([method, fn]) => [
          method,
          (...args: unknown[]) => {
            // A mock must never pretend that money moved in production.
            if (production) return Promise.reject(new AppError('network', `${token.name} is not configured.`));
            return policy.execute(() => (fn as (...a: unknown[]) => Promise<unknown>)(...args));
          },
        ]),
      );
    },
  };
}

export const adapterProviders: Provider[] = [adapter<BankFeedAdapter>(BankFeedAdapter, bank, true), adapter<OcrAdapter>(OcrAdapter, ocr, true)];
export const adapterTokens = [BankFeedAdapter, OcrAdapter];
