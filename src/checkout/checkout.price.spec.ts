import { CheckoutService } from './checkout.service.js';

const now = new Date('2026-12-23T10:00:00Z');
const variant = '00000000-0000-4000-8000-000000000001';

/** Catalogue rows come from a stub; the pricing path (catalogue → price list → promotions → VAT) is real. */
function service() {
  const rows = [{ variant: { id: variant, price: null }, product: { id: 'P', name: 'Kettle', price: 10_000n, status: 'active', category: 'home-kitchen', channels: ['web'] } }];
  const tx = { select: () => ({ from: () => ({ innerJoin: () => ({ where: async () => rows }) }) }) };
  const selling = {
    lists: async () => [{ id: 'l', active: true, startsAt: null, endsAt: null, priority: 0, partyIds: ['vip'], items: [{ type: 'variant', sellableId: variant, price: 1n, minQty: 1 }] }],
    promotions: async () => [],
  };
  const args: unknown[] = [{ withTx: (fn: (t: unknown) => unknown) => fn(tx) }, { now: () => now, today: () => '2026-12-23' }, { get: () => 'k'.repeat(32) }, selling];
  // The eleventh dependency is the feature switches.
  args[10] = { assert: async () => {} };
  return new (CheckoutService as unknown as new (...a: unknown[]) => CheckoutService)(...args);
}

describe('CheckoutService.price', () => {
  it('takes catalogue prices, adds delivery, and never trusts a guest party id', async () => {
    const { CompanyContext } = await import('../shared/tenancy.js');
    const price = await CompanyContext.run({ companyId: 'c' }, () => service().price({ lines: [{ type: 'variant', id: variant, qty: 2 }], pickup: false, channel: 'web', partyId: 'vip' }));
    expect([price.subtotal, price.deliveryFee, price.total, price.net + price.vat]).toEqual([20_000n, 2_000n, 22_000n, 22_000n]);
  });
});
