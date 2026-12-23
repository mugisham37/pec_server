declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    /** Money out to a customer's mobile wallet; `reference` is the provider's dedupe key. */
    'shop.payout': { provider: 'momo' | 'airtel'; phone: string; amount: string; reference: string; notifyUserId: string };
    'shop.sms': { phone: string; text: string };
  }
}
export {};
