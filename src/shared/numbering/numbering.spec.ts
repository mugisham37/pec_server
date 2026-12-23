import { Clock } from '../clock.js';
import { NumberingService } from './numbering.service.js';

const tx = (format: object | undefined, last: number) =>
  ({
    select: () => ({ from: () => ({ where: async () => (format ? [format] : []) }) }),
    insert: () => ({ values: () => ({ onConflictDoUpdate: () => ({ returning: async () => [{ last }] }) }) }),
  }) as never;

describe('NumberingService', () => {
  const numbering = new NumberingService(Clock.at('2026-12-31T23:30:00+02:00'));
  it('uses the default format and the Kigali year', async () => {
    await expect(numbering.next(tx(undefined, 66), 'c', 'requisition')).resolves.toBe('REQ-2026-0066');
  });
  it('uses the company format and grows past the padding', async () => {
    const format = { prefix: 'RQ', sep: '/', year: 'YY', pad: 2, reset: 'yearly' };
    await expect(numbering.next(tx(format, 100), 'c', 'requisition')).resolves.toBe('RQ/26/100');
  });
});
