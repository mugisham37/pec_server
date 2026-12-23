import { createHmac } from 'node:crypto';
import { call, json, msisdn, need, same } from './http.js';
import type { CollectRequest, Credentials, Hook, Mode, OperationKind, PaymentProvider, PayoutRequest, ProviderResult, RefundRequest } from './provider.types.js';

type Product = 'collection' | 'disbursement';
const STATUS = { SUCCESSFUL: 'succeeded', FAILED: 'failed' } as const;
const PATH: Record<OperationKind, [Product, string]> = { collect: ['collection', 'requesttopay'], payout: ['disbursement', 'transfer'], refund: ['disbursement', 'refund'] };

/**
 * MTN MoMo Open API (momodeveloper.mtn.com): Collections and Disbursements.
 * Credentials: {collection,disbursement}SubscriptionKey / ApiUser / ApiKey, webhookSecret, callbackBase.
 */
export class MomoProvider implements PaymentProvider {
  constructor(
    private readonly c: Credentials,
    private readonly mode: Mode,
  ) {}

  private get base() {
    return this.mode === 'live' ? 'https://proxy.momoapi.mtn.com' : 'https://sandbox.momodeveloper.mtn.com';
  }

  private async auth(product: Product) {
    const basic = Buffer.from(`${need(this.c, `${product}ApiUser`)}:${need(this.c, `${product}ApiKey`)}`).toString('base64');
    const key = need(this.c, `${product}SubscriptionKey`);
    const { data } = await call(`${this.base}/${product}/token/`, { method: 'POST', headers: { authorization: `Basic ${basic}`, 'ocp-apim-subscription-key': key } });
    return { authorization: `Bearer ${data.access_token}`, 'ocp-apim-subscription-key': key, 'x-target-environment': this.mode === 'live' ? 'mtnrwanda' : 'sandbox' };
  }

  private async send(kind: OperationKind, reference: string, body: object): Promise<ProviderResult> {
    const [product, path] = PATH[kind];
    const headers: Record<string, string> = { ...(await this.auth(product)), 'x-reference-id': reference };
    if (this.c.callbackBase) headers['x-callback-url'] = `${this.c.callbackBase}/api/hooks/momo?token=${this.token(reference)}`;
    // 409: this reference was already accepted.
    await call(`${this.base}/${product}/v1_0/${path}`, json(body, headers), [409]);
    return { providerRef: reference, status: 'pending' };
  }

  // The sandbox only accepts EUR.
  private money = (amount: bigint, currency: string) => ({ amount: String(amount), currency: this.mode === 'live' ? currency : 'EUR' });
  private party = (phone: string) => ({ partyIdType: 'MSISDN', partyId: msisdn(phone) });
  private note = (reference: string) => ({ externalId: reference, payerMessage: 'PEC', payeeNote: 'PEC' });

  collect(r: CollectRequest) {
    return this.send('collect', r.reference, { ...this.money(r.amount, r.currency), ...this.note(r.reference), payer: this.party(r.phone!) });
  }
  payout(r: PayoutRequest) {
    return this.send('payout', r.reference, { ...this.money(r.amount, r.currency), ...this.note(r.reference), payee: this.party(r.phone) });
  }
  refund(r: RefundRequest) {
    return this.send('refund', r.reference, { ...this.money(r.amount, r.currency), ...this.note(r.reference), referenceIdToRefund: r.originalRef });
  }

  async status(providerRef: string, kind: OperationKind): Promise<ProviderResult> {
    const [product, path] = PATH[kind];
    const { data } = await call(`${this.base}/${product}/v1_0/${path}/${encodeURIComponent(providerRef)}`, { headers: await this.auth(product) });
    return { providerRef, status: STATUS[data.status as keyof typeof STATUS] ?? 'pending', reason: typeof data.reason === 'string' ? data.reason : data.reason?.code };
  }

  private token(reference: string) {
    return createHmac('sha256', need(this.c, 'webhookSecret')).update(reference).digest('hex');
  }
  /** MoMo does not sign callbacks: we put our own token in the callback URL. */
  verifyWebhook(hook: Hook, reference: string) {
    return !!this.c.webhookSecret && same(hook.query.token, this.token(reference));
  }
  async ping() {
    await this.auth('collection');
  }
}
