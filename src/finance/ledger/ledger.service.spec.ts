import { Clock } from '../../shared/clock.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { LedgerService } from './ledger.service.js';

const service = new LedgerService(Clock.at('2026-12-21T09:00:00Z'), {} as never);
const post = (lines: { account: string; debit?: bigint; credit?: bigint }[]) =>
  CompanyContext.run({ companyId: 'c' }, () => service.post({} as never, { date: '2026-12-21', memo: 'm', source: { type: 't', id: 'i' }, lines }));

describe('LedgerService.post', () => {
  it('refuses unbalanced and two-sided entries before touching the database', async () => {
    await expect(post([{ account: '1100', debit: 100n }, { account: '4000', credit: 99n }])).rejects.toThrow('not balanced');
    await expect(post([{ account: '1100', debit: 100n }])).rejects.toThrow('not balanced');
    await expect(post([{ account: '1100', debit: 1n, credit: 1n }, { account: '4000', credit: 0n }])).rejects.toThrow('one positive side');
    await expect(post([{ account: '1100', debit: -5n }, { account: '4000', credit: -5n }])).rejects.toThrow('one positive side');
  });
});
