import type { Provider, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { ResilienceService } from '@nestjs/resilience';
import type { Env } from '../../config/env.js';
import { AppError } from '../errors.js';
import { uuidv7 } from '../ids.js';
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
export type MoneyRequest = { reference: string; phone: string; amount: Money };
export type MoneyResult = { providerRef: string; status: 'pending' | 'success' | 'failed' };
/** `reference` is the provider's dedupe key: reuse it when retrying a payment. */
export abstract class MobileMoneyAdapter {
  abstract collect(request: MoneyRequest): Promise<MoneyResult>;
  abstract payout(request: MoneyRequest): Promise<MoneyResult>;
  abstract status(providerRef: string): Promise<MoneyResult>;
}
export abstract class MomoAdapter extends MobileMoneyAdapter {}
export abstract class AirtelAdapter extends MobileMoneyAdapter {}
export type BankFeedLine = { externalId: string; date: string; description: string; amount: Money; direction: 'in' | 'out' };
export abstract class BankFeedAdapter {
  abstract fetch(accountNumber: string, from: string, to: string): Promise<BankFeedLine[]>;
}
export type ReceiptRead = { vendor?: string; amount?: Money; vat?: Money; date?: string; tin?: string; ebmNumber?: string; confidence: number };
export abstract class OcrAdapter {
  abstract readReceipt(file: Uint8Array, mime: string): Promise<ReceiptRead>;
}

// Dev mocks. As in the demo, phone numbers ending in 0 fail.
const money = {
  collect: async ({ phone }: MoneyRequest): Promise<MoneyResult> => ({ providerRef: `mock-${uuidv7()}`, status: phone.endsWith('0') ? 'failed' : 'pending' }),
  payout: async ({ phone }: MoneyRequest): Promise<MoneyResult> => ({ providerRef: `mock-${uuidv7()}`, status: phone.endsWith('0') ? 'failed' : 'success' }),
  status: async (providerRef: string): Promise<MoneyResult> => ({ providerRef, status: 'success' }),
};
const ebm: EbmAdapter = {
  issueInvoice: async ({ reference }) => ({ ebmNumber: `MOCK-EBM-${reference}`, issuedAt: new Date() }),
  verifyReceipt: async (ebmNumber) => ({ valid: ebmNumber.length > 5 }),
};
const tin: TinLookupAdapter = { lookup: async (n) => (/^\d{9}$/.test(n) ? { name: `Mock trader ${n}`, vatRegistered: true } : null) };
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

export const adapterProviders: Provider[] = [
  adapter<EbmAdapter>(EbmAdapter, ebm),
  adapter<TinLookupAdapter>(TinLookupAdapter, tin, true),
  adapter<MomoAdapter>(MomoAdapter, money),
  adapter<AirtelAdapter>(AirtelAdapter, money),
  adapter<BankFeedAdapter>(BankFeedAdapter, bank, true),
  adapter<OcrAdapter>(OcrAdapter, ocr, true),
];
export const adapterTokens = [EbmAdapter, TinLookupAdapter, MomoAdapter, AirtelAdapter, BankFeedAdapter, OcrAdapter];
