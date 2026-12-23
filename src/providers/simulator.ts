import { createHmac } from 'node:crypto';
import { AppError } from '../shared/errors.js';
import { header, same } from './http.js';
import type { CollectRequest, Credentials, FiscalDocument, FiscalProvider, Hook, PaymentProvider, PayoutRequest, ProviderResult, RefundRequest, TinLookup } from './provider.types.js';

export const SIM_HEADER = 'x-sim-signature';

/**
 * Stateless: the providerRef carries the outcome and when it is due, so any process can answer `status`.
 * Settings (as credentials): delayMs (default 5000), failureRate (0..1), feeBps. Phones ending in 0 always fail.
 */
export class SimulatorProvider implements PaymentProvider, FiscalProvider, TinLookup {
  constructor(
    private readonly secret: string,
    private readonly c: Credentials = {},
    private readonly now: () => number = Date.now,
    private readonly random: () => number = Math.random,
  ) {}

  get delayMs() {
    return Number(this.c.delayMs ?? 5_000);
  }

  private start(reference: string, amount: bigint, phone?: string): ProviderResult {
    const fails = !!phone?.endsWith('0') || this.random() < Number(this.c.failureRate ?? 0);
    const due = this.now() + this.delayMs;
    return { providerRef: `sim-${fails ? 'f' : 's'}-${due}-${amount}-${reference}`, status: 'pending' };
  }
  async collect(r: CollectRequest) {
    return this.start(r.reference, r.amount, r.phone);
  }
  async payout(r: PayoutRequest) {
    return this.start(r.reference, r.amount, r.phone);
  }
  async refund(r: RefundRequest) {
    return this.start(r.reference, r.amount, r.phone);
  }

  async status(providerRef: string): Promise<ProviderResult> {
    const [, outcome, due, amount] = providerRef.split('-');
    if (!due) throw new AppError('not-found', 'Unknown simulator transaction.');
    if (this.now() < Number(due)) return { providerRef, status: 'pending' };
    if (outcome === 'f') return { providerRef, status: 'failed', reason: 'The payer declined (simulated).' };
    return { providerRef, status: 'succeeded', fee: (BigInt(amount!) * BigInt(this.c.feeBps ?? 0)) / 10_000n };
  }

  sign(raw: string) {
    return createHmac('sha256', this.secret).update(raw).digest('hex');
  }
  verifyWebhook(hook: Hook) {
    return same(header(hook, SIM_HEADER), this.sign(hook.raw));
  }

  async signReceipt({ reference }: FiscalDocument) {
    return { ebmNumber: `MOCK-EBM-${reference}`, issuedAt: new Date(this.now()) };
  }
  async creditNote({ reference }: FiscalDocument) {
    return { ebmNumber: `MOCK-EBM-CN-${reference}`, issuedAt: new Date(this.now()) };
  }
  async verifyReceipt(ebmNumber: string) {
    return { valid: ebmNumber.length > 5 };
  }
  async lookup(tin: string) {
    return /^\d{9}$/.test(tin) ? { name: `Mock trader ${tin}`, vatRegistered: true } : null;
  }
  async ping() {}
}
