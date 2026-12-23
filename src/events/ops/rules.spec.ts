import { agentSale, breakEven, nps, settlement, tierPrice, withholding, parseNames } from './rules.js';

describe('event operation rules', () => {
  it('moves prices by date and sold count, and discounts groups', () => {
    const tiers = [{ price: 12n, afterSold: 50 }, { price: 15n, from: '2030-01-01' }, { price: 8n, minQty: 10 }];
    const at = (today: string, sold: number, qty = 1) => tierPrice(10n, tiers, { today, sold, qty });
    expect(at('2029-01-01', 0)).toBe(10n);
    expect(at('2029-01-01', 50)).toBe(12n);
    expect(at('2030-01-02', 0)).toBe(15n);
    expect(at('2029-01-01', 0, 10)).toBe(8n);
  });

  it('settles partner deals and never shares a loss', () => {
    expect(settlement({ basis: 'profit', shareBps: 5000, flat: 100n }, { tickets: 1000n, other: 0n, costs: 400n }).total).toBe(400n);
    expect(settlement({ basis: 'profit', shareBps: 5000, flat: 100n }, { tickets: 100n, other: 0n, costs: 400n }).total).toBe(100n);
    expect(settlement({ basis: 'revenue', shareBps: 1000, flat: 0n }, { tickets: 1000n, other: 500n, costs: 9999n }).total).toBe(150n);
  });

  it('splits fees, agent sales, survey scores and break-even', () => {
    expect(withholding(1_000_000n)).toEqual({ gross: 1_000_000n, wht: 150_000n, net: 850_000n });
    expect(agentSale(10_000n, 500)).toEqual({ commission: 500n, fromFloat: 9_500n });
    expect(nps([10, 9, 7, 3])).toBe(25);
    expect(breakEven(1000n, 100n, 500n, 5, 0n)).toBe(4);
  });
});

it('reads a named list from CSV', () => {
  expect(parseNames('Name,Phone\r\n"Uwase, Aline",0788111222,a@b.rw\n\nEric')).toEqual([{ name: 'Uwase, Aline', phone: '0788111222', email: 'a@b.rw' }, { name: 'Eric', phone: undefined, email: undefined }]);
});
