import { describe, expect, it } from 'vitest';
import { discountTooBig, invoiceSplit, lineShare, moveBlocker, normalizeRwPhone, receiptBill, reorderQty, totalOf, vatOf } from './ecommerce.rules.js';

describe('shop rules', () => {
  it('follows the demo VAT, bill and discount maths', () => {
    const o = {
      lines: [
        { qty: 2, unitPrice: 9_000n, discount: 0n },
        { qty: 1, unitPrice: 24_000n, discount: 2_400n },
      ],
      discount: 0n,
      deliveryFee: 2_000n,
    };
    expect([totalOf(o), vatOf(o)]).toEqual([41_600n, 6_346n]);
    expect(receiptBill([{ good: 35, unitCost: 22_000n }, { good: 60, unitCost: 10_000n }])).toEqual({ net: 1_370_000n, vat: 246_600n, total: 1_616_600n });
    for (const gross of [1n, 119n, 41_600n, 999_999n]) {
      const s = invoiceSplit(gross);
      expect(s.net + s.vat + s.rounding).toBe(gross);
    }
    expect(discountTooBig(2_400n, 24_000n)).toBe(false);
    expect(discountTooBig(2_401n, 24_000n)).toBe(true);
    expect(lineShare({ qty: 3, unitPrice: 100n, discount: 1n }, 1)).toBe(100n);
  });

  it('guards order moves', () => {
    const o = { status: 'dispatched' as const, paymentStatus: 'unpaid', paymentMethod: 'cod', riderName: 'x', pickup: false };
    expect(moveBlocker(o, 'delivered')).toMatch(/payment not collected \(COD\)/);
    expect(moveBlocker({ ...o, paymentStatus: 'paid' }, 'delivered')).toBeUndefined();
    expect(reorderQty({ available: 3, incoming: 0, lowStockAt: 15, maxStock: 50 })).toBe(47);
    expect(normalizeRwPhone('0788 451 206')).toBe('+250 788 451 206');
    expect(normalizeRwPhone('12345')).toBeNull();
  });
});
