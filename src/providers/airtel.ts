import { createHmac } from 'node:crypto';
import { call, json, msisdn, need, same } from './http.js';
import type { CollectRequest, Credentials, Hook, Mode, OperationKind, PaymentProvider, PayoutRequest, ProviderResult, RefundRequest } from './provider.types.js';

const STATUS = { TS: 'succeeded', TF: 'failed' } as const;

/**
 * Airtel Africa Open API (developers.airtel.africa): collections, disbursements, refund.
 * Credentials: clientId, clientSecret, encryptedPin (disbursement PIN, RSA-encrypted as Airtel describes), hashKey.
 * shortcut: the transaction id is our uuid; if Airtel rejects the format in sandbox, strip the dashes here and in webhooks.
 */
export class AirtelProvider implements PaymentProvider {
  constructor(
    private readonly c: Credentials,
    private readonly mode: Mode,
  ) {}

  private get base() {
    return this.mode === 'live' ? 'https://openapi.airtel.africa' : 'https://openapiuat.airtel.africa';
  }

  private async auth(currency = 'RWF') {
    const { data } = await call(`${this.base}/auth/oauth2/token`, json({ client_id: need(this.c, 'clientId'), client_secret: need(this.c, 'clientSecret'), grant_type: 'client_credentials' }));
    return { authorization: `Bearer ${data.access_token}`, 'x-country': 'RW', 'x-currency': currency, accept: '*/*' };
  }

  // Airtel wants the number without the country code.
  private local = (phone: string) => msisdn(phone).slice(3);

  async collect(r: CollectRequest): Promise<ProviderResult> {
    await call(
      `${this.base}/merchant/v1/payments/`,
      json({ reference: 'PEC', subscriber: { country: 'RW', currency: r.currency, msisdn: this.local(r.phone!) }, transaction: { amount: Number(r.amount), country: 'RW', currency: r.currency, id: r.reference } }, await this.auth(r.currency)),
      [409],
    );
    return { providerRef: r.reference, status: 'pending' };
  }

  async payout(r: PayoutRequest): Promise<ProviderResult> {
    await call(
      `${this.base}/standard/v1/disbursements/`,
      json({ payee: { msisdn: this.local(r.phone) }, reference: 'PEC', pin: need(this.c, 'encryptedPin'), transaction: { amount: Number(r.amount), id: r.reference } }, await this.auth(r.currency)),
      [409],
    );
    return { providerRef: r.reference, status: 'pending' };
  }

  /** Airtel refunds the whole collection only. */
  async refund(r: RefundRequest): Promise<ProviderResult> {
    const original = await this.read(r.originalRef, 'collect');
    const { data } = await call(`${this.base}/standard/v1/payments/refund`, json({ transaction: { airtel_money_id: original.airtel_money_id } }, await this.auth(r.currency)));
    return { providerRef: r.reference, status: data.status?.success ? 'succeeded' : 'failed' };
  }

  private async read(providerRef: string, kind: OperationKind) {
    const path = kind === 'collect' ? 'payments' : 'disbursements';
    const { data } = await call(`${this.base}/standard/v1/${path}/${encodeURIComponent(providerRef)}`, { headers: await this.auth() });
    return data.data?.transaction ?? {};
  }

  async status(providerRef: string, kind: OperationKind): Promise<ProviderResult> {
    // A refund answers synchronously; there is no refund enquiry.
    if (kind === 'refund') return { providerRef, status: 'succeeded' };
    const t = await this.read(providerRef, kind);
    return { providerRef, status: STATUS[t.status as keyof typeof STATUS] ?? 'pending', reason: t.message };
  }

  verifyWebhook(hook: Hook) {
    const { hash, ...body } = (hook.body ?? {}) as { hash?: string };
    return !!this.c.hashKey && same(hash, createHmac('sha256', this.c.hashKey).update(JSON.stringify(body)).digest('base64'));
  }
  async ping() {
    await this.auth();
  }
}
