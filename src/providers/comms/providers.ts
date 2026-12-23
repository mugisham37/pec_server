/*
 * Outside message providers. Each real adapter is written to the provider's public docs and is not yet
 * verified against a sandbox. Never call them inside a database transaction.
 */
import { Logger } from '@nestjs/common';
import type { Mailer } from '@nestjs/mail';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';

export type OutMessage = { to: string; subject: string; body: string };
export type SendResult = { providerRef?: string };
export type DeliveryUpdate = { providerRef: string; status: 'sent' | 'delivered' | 'failed'; error?: string };
export interface SmsProvider {
  readonly name: string;
  send(message: OutMessage): Promise<SendResult>;
}
export type EmailProvider = SmsProvider;
export type WhatsAppProvider = SmsProvider;

const TIMEOUT = 10_000;
async function call(url: string, init: RequestInit): Promise<any> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(TIMEOUT) });
  // The body may echo the number or text, so only the status reaches the error.
  if (!res.ok) throw new AppError('network', `Provider answered ${res.status}.`);
  return res.json();
}

/** Dev and test. Numbers ending in 0000 fail; refuses in production so nothing is silently dropped. */
export class SimulatorProvider implements SmsProvider {
  readonly name = 'simulator';
  constructor(private readonly env: string) {}
  async send({ to, body }: OutMessage) {
    if (this.env === 'production') throw new AppError('network', 'No message provider is configured.');
    if (to.endsWith('0000')) throw new AppError('network', 'Simulated failure.');
    // Nothing leaves the server; developers read codes and links here.
    if (this.env === 'development') new Logger('Comms').warn(`to …${to.slice(-4)} (simulator): ${body}`);
    return { providerRef: `sim-${uuidv7()}` };
  }
}

export class AfricasTalkingSms implements SmsProvider {
  readonly name = 'africastalking';
  constructor(private readonly options: { username: string; apiKey: string; sender?: string }) {}
  async send({ to, body }: OutMessage) {
    const { username, apiKey, sender } = this.options;
    const host = username === 'sandbox' ? 'api.sandbox.africastalking.com' : 'api.africastalking.com';
    const json = await call(`https://${host}/version1/messaging`, {
      method: 'POST',
      headers: { apiKey, accept: 'application/json' },
      body: new URLSearchParams({ username, to, message: body, ...(sender && { from: sender }) }),
    });
    const r = json?.SMSMessageData?.Recipients?.[0];
    if (r?.status !== 'Success') throw new AppError('network', `SMS refused: ${r?.status ?? 'no recipient'}.`);
    return { providerRef: String(r.messageId) };
  }
}

export class PindoSms implements SmsProvider {
  readonly name = 'pindo';
  constructor(private readonly options: { token: string; sender?: string }) {}
  async send({ to, body }: OutMessage) {
    const json = await call('https://api.pindo.io/v1/sms/', {
      method: 'POST',
      headers: { authorization: `Bearer ${this.options.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ to, text: body, sender: this.options.sender ?? 'PEC' }),
    });
    return { providerRef: json?.sms_id === undefined ? undefined : String(json.sms_id) };
  }
}

/** shortcut: free text only reaches people who wrote in the last 24 h; use approved templates before go-live. */
export class WhatsAppCloud implements WhatsAppProvider {
  readonly name = 'whatsapp';
  constructor(private readonly options: { token: string; phoneNumberId: string }) {}
  async send({ to, body }: OutMessage) {
    const json = await call(`https://graph.facebook.com/v21.0/${this.options.phoneNumberId}/messages`, {
      method: 'POST',
      headers: { authorization: `Bearer ${this.options.token}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messaging_product: 'whatsapp', to: to.replace(/^\+/, ''), type: 'text', text: { body } }),
    });
    return { providerRef: json?.messages?.[0]?.id };
  }
}

/** Email goes through `@nestjs/mail`; the transport (SMTP, SES, log) is chosen where the module is set up. */
export class MailerEmail implements EmailProvider {
  readonly name = 'mail';
  constructor(private readonly mailer: Mailer) {}
  async send({ to, subject, body }: OutMessage) {
    await this.mailer.send({ to, subject, text: body });
    return {};
  }
}

/** Delivery reports, mapped to our statuses. Unknown shapes give nothing. */
export function parseDeliveryReport(provider: string, payload: any): DeliveryUpdate[] {
  if (provider === 'whatsapp') {
    const statuses: any[] = (payload?.entry ?? []).flatMap((e: any) => (e?.changes ?? []).flatMap((c: any) => c?.value?.statuses ?? []));
    return statuses.flatMap((s) => {
      const status = s.status === 'read' ? 'delivered' : s.status;
      return s.id && ['sent', 'delivered', 'failed'].includes(status) ? [{ providerRef: String(s.id), status, error: s.errors?.[0]?.title }] : [];
    });
  }
  // shortcut: Pindo's report field names are unverified.
  const providerRef = provider === 'pindo' ? payload?.sms_id : provider === 'africastalking' ? payload?.id : payload?.providerRef;
  const raw = String((provider === 'pindo' ? payload?.sms_status : payload?.status) ?? '').toLowerCase();
  const status = ['delivrd', 'delivered', 'success'].includes(raw) ? 'delivered' : ['failed', 'rejected', 'undeliv', 'expired'].includes(raw) ? 'failed' : ['sent', 'buffered'].includes(raw) ? 'sent' : undefined;
  return providerRef && status ? [{ providerRef: String(providerRef), status, error: payload?.failureReason }] : [];
}
