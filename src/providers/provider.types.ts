export const PROVIDERS = ['momo', 'airtel', 'flutterwave', 'rra', 'africastalking', 'pindo', 'whatsapp', 'smtp', 'resend'] as const;
export type ProviderName = (typeof PROVIDERS)[number];
export type Capability = 'mobile-money' | 'card' | 'fiscal' | 'tin' | 'sms' | 'email' | 'whatsapp';
export const CAPABILITY: Record<ProviderName, Capability[]> = { momo: ['mobile-money'], airtel: ['mobile-money'], flutterwave: ['card'], rra: ['fiscal', 'tin'], africastalking: ['sms'], pindo: ['sms'], whatsapp: ['whatsapp'], smtp: ['email'], resend: ['email'] };
export type Mode = 'sim' | 'sandbox' | 'live';
export type Credentials = Record<string, string>;

export type CollectRequest = { reference: string; amount: bigint; currency: string; phone?: string; email?: string; name?: string; returnUrl?: string };
export type PayoutRequest = { reference: string; amount: bigint; currency: string; phone: string };
/** `originalRef` is the providerRef of the collection being refunded. */
export type RefundRequest = PayoutRequest & { originalRef: string };
export type ProviderStatus = 'pending' | 'succeeded' | 'failed';
export type ProviderResult = { providerRef: string; status: ProviderStatus; fee?: bigint; reason?: string; redirectUrl?: string; /** A reusable card token from a successful card payment. */ card?: { token: string; last4: string; brand?: string } };
export type OperationKind = 'collect' | 'payout' | 'refund';
export type Hook = { headers: Record<string, string | string[] | undefined>; raw: string; body: unknown; query: Record<string, unknown> };

/** `reference` is our dedupe key: sending the same one twice must not move money twice. */
export interface PaymentProvider {
  collect(request: CollectRequest): Promise<ProviderResult>;
  payout(request: PayoutRequest): Promise<ProviderResult>;
  refund(request: RefundRequest): Promise<ProviderResult>;
  status(providerRef: string, kind: OperationKind): Promise<ProviderResult>;
  /** Synchronous: is this callback really from the provider? `status()` stays the authority on the outcome. */
  verifyWebhook(hook: Hook, reference: string): boolean;
  ping(): Promise<void>;
}

export type FiscalReceipt = { ebmNumber: string; issuedAt: Date; signature?: string };
export type FiscalDocument = { reference: string; buyerTin?: string; total: bigint; vat: bigint };
export interface FiscalProvider {
  signReceipt(doc: FiscalDocument): Promise<FiscalReceipt>;
  creditNote(doc: FiscalDocument & { originalEbmNumber: string }): Promise<FiscalReceipt>;
  verifyReceipt(ebmNumber: string): Promise<{ valid: boolean }>;
  ping(): Promise<void>;
}

export interface TinLookup {
  lookup(tin: string): Promise<{ name: string; vatRegistered: boolean } | null>;
  ping(): Promise<void>;
}

/** `amount` is signed: money in is positive. */
export type StatementLine = { date: string; description: string; amount: bigint };
export interface BankStatementParser {
  parse(content: string): StatementLine[];
}

/** The reference we put on the request, as each provider echoes it back. */
export function webhookReference(body: unknown): string | undefined {
  const b = (body ?? {}) as Record<string, any>;
  const value = b.reference ?? b.externalId ?? b.transaction?.id ?? b.data?.tx_ref ?? b.txRef;
  return typeof value === 'string' ? value : undefined;
}
