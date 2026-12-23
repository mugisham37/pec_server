import { allocate, loadedCost, matchInvoice, matrix, pointsFor } from './rules.js';
import { parseLines } from './kit.js';

describe('retail rules', () => {
  it('allocates without losing francs', () => expect(allocate(100n, [1n, 1n, 1n])).toEqual([33n, 33n, 34n]));
  it('loads landed cost onto the average', () => expect(loadedCost(1000n, 10, 500n)).toBe(1050n));
  it('matches supplier invoices', () => {
    expect(matchInvoice(1000n, 1000n)).toBe('matched');
    expect(matchInvoice(1100n, 1000n)).toBe('exception');
    expect(matchInvoice(0n, 0n)).toBe('exception');
  });
  it('builds the option matrix', () => expect(matrix({ Size: ['S', 'M'], Colour: ['Red', 'Blue'] })).toHaveLength(4));
  it('earns a point per 100 RWF', () => expect(pointsFor(15_099n)).toBe(150));
  it('parses order lines', () => {
    expect(parseLines('AB-1, 2\nCD-2,3,500')).toEqual([{ sku: 'AB-1', qty: 2, price: undefined }, { sku: 'CD-2', qty: 3, price: 500n }]);
    expect(() => parseLines('AB-1')).toThrow();
  });
});
