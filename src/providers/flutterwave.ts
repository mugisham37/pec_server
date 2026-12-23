import { call, header, json, need, noPayout, same } from './http.js';
import type { CollectRequest, Credentials, Hook, PaymentProvider, ProviderResult, RefundRequest } from './provider.types.js';

const API = 'https://api.flutterwave.com/v3';

/**
 * Flutterwave v3 hosted checkout: card data never touches PEC. Sandbox or live is decided by the key.
 * Credentials: secretKey, webhookHash (the "secret hash" set in the dashboard).
 */
export class FlutterwaveProvider implements PaymentProvider {
  constructor(private readonly c: Credentials) {}

  private auth = () => ({ authorization: `Bearer ${need(this.c, 'secretKey')}` });

  async collect(r: CollectRequest): Promise<ProviderResult> {
    const { data } = await call(
      `${API}/payments`,
      json({ tx_ref: r.reference, amount: String(r.amount), currency: r.currency, redirect_url: r.returnUrl, customer: { email: r.email ?? 'payments@pec.rw', phonenumber: r.phone, name: r.name } }, this.auth()),
    );
    return { providerRef: r.reference, status: 'pending', redirectUrl: data.data?.link };
  }

  private async find(reference: string) {
    // 400/404: the payer has not completed checkout yet.
    const { data } = await call(`${API}/transactions/verify_by_reference?tx_ref=${encodeURIComponent(reference)}`, { headers: this.auth() }, [400, 404]);
    return data.data;
  }

  async status(providerRef: string): Promise<ProviderResult> {
    const t = await this.find(providerRef);
    const status = t?.status === 'successful' ? 'succeeded' : t?.status === 'failed' ? 'failed' : 'pending';
    const card = status === 'succeeded' && t?.card?.token ? { token: String(t.card.token), last4: String(t.card.last_4digits ?? ''), brand: t.card.type ? String(t.card.type) : undefined } : undefined;
    return { providerRef, status, fee: t?.app_fee ? BigInt(Math.round(t.app_fee)) : undefined, reason: t?.processor_response, card };
  }

  async refund(r: RefundRequest): Promise<ProviderResult> {
    const t = await this.find(r.originalRef);
    const { data } = await call(`${API}/transactions/${Number(t?.id)}/refund`, json({ amount: Number(r.amount) }, this.auth()));
    return { providerRef: r.originalRef, status: data.status === 'success' ? 'succeeded' : 'failed' };
  }

  payout = noPayout;
  verifyWebhook(hook: Hook) {
    return !!this.c.webhookHash && same(header(hook, 'verif-hash'), this.c.webhookHash);
  }
  async ping() {
    await call(`${API}/banks/RW`, { headers: this.auth() });
  }
}
