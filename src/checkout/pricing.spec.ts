import { priceCart, spread, unitPrice, type PriceLine, type Promotion } from './pricing.js';

const now = new Date('2026-12-23T10:00:00Z');
const promo = (p: Partial<Promotion>): Promotion => ({ id: 'p', name: 'p', code: null, kind: 'percent', value: 10n, buyQty: null, getQty: null, scope: {}, minSpend: null, limitPerParty: null, limitTotal: null, startsAt: null, endsAt: null, active: true, used: 0, usedByBuyer: 0, ...p });
const lines: PriceLine[] = [
  { type: 'variant', id: 'a', productId: 'A', category: 'beauty', qty: 3, unitPrice: 1000n },
  { type: 'variant', id: 'b', productId: 'B', category: 'fashion', qty: 1, unitPrice: 2000n },
];
const price = (p: Partial<Promotion>, code?: string, deliveryFee = 2000n) => priceCart(lines, [promo(p)], { now, deliveryFee, code });

describe('priceCart', () => {
  it('prices a cart with VAT inside the total', () => {
    const c = priceCart(lines, [], { now, deliveryFee: 900n });
    expect([c.subtotal, c.total, c.net + c.vat]).toEqual([5000n, 5900n, 5900n]);
    expect(c.vat).toBe(900n);
  });
  it('applies percent within scope, amount capped, free delivery, bxgy and bundle', () => {
    expect(price({ scope: { categories: ['beauty'] } }).discount).toBe(300n);
    expect(price({ kind: 'amount', value: 9999n }).discount).toBe(5000n);
    expect(price({ kind: 'free-delivery' }).total).toBe(5000n);
    expect(price({ kind: 'bxgy', buyQty: 2, getQty: 1, scope: { productIds: ['A'] } }).discount).toBe(1000n);
    expect(price({ kind: 'bundle', value: 2500n, scope: { productIds: ['A', 'B'] } }).discount).toBe(500n);
  });
  it('explains a code that does not apply', () => {
    expect(price({ code: 'SAVE', minSpend: 9000n }, 'save').error).toMatch(/Spend at least/);
    expect(price({ code: 'SAVE', limitTotal: 1, used: 1 }, 'SAVE').error).toMatch(/used up/);
    expect(price({ code: 'SAVE', limitPerParty: 1, usedByBuyer: 1 }, 'SAVE').error).toMatch(/already used/);
    expect(price({ code: 'SAVE', endsAt: now }, 'SAVE').error).toMatch(/not running/);
    expect(price({}, 'NOPE').error).toBe('Unknown code.');
    // A coded promotion does nothing without its code.
    expect(price({ code: 'SAVE' }).discount).toBe(0n);
  });
});

describe('unitPrice', () => {
  const list = { id: 'l', active: true, startsAt: null, endsAt: null, priority: 1, partyIds: ['vip'], items: [{ type: 'variant' as const, sellableId: 'a', price: 800n, minQty: 2 }] };
  it('needs the party and the quantity', () => {
    expect(unitPrice(1000n, { type: 'variant', id: 'a', qty: 2 }, [list], now, 'vip')).toBe(800n);
    expect(unitPrice(1000n, { type: 'variant', id: 'a', qty: 1 }, [list], now, 'vip')).toBe(1000n);
    expect(unitPrice(1000n, { type: 'variant', id: 'a', qty: 2 }, [list], now)).toBe(1000n);
  });
});

it('spreads a discount without losing francs', () => {
  expect(spread([100n, 100n, 100n], 100n).reduce((s, x) => s + x, 0n)).toBe(200n);
});
