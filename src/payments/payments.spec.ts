import { describe, expect, it, vi } from 'vitest';
import { SimulatorProvider, SIM_HEADER } from '../providers/simulator.js';
import { csvStatement, mt940Statement } from '../providers/statements.js';
import { CompanyContext } from '../shared/tenancy.js';
import { assertMove, canMove } from './payments.rules.js';
import { PaymentsService } from './payments.service.js';
import { WebhooksService } from './webhooks.service.js';

const reference = '0193f0a0-0000-7000-8000-000000000001';

describe('intent state machine', () => {
  it('always lets arrived money through, once', () => {
    for (const from of ['created', 'pending', 'failed', 'expired', 'cancelled'] as const) expect(canMove(from, 'succeeded')).toBe(true);
    expect(canMove('succeeded', 'succeeded')).toBe(false);
    expect(() => assertMove('succeeded', 'cancelled')).toThrow();
    expect(() => assertMove('cancelled', 'pending')).toThrow();
  });
  it('never cancels or re-sends money that may already be leaving', () => {
    expect(() => assertMove('pending', 'cancelled', 'out')).toThrow();
    expect(() => assertMove('expired', 'pending', 'out')).toThrow();
    expect(() => assertMove('pending', 'cancelled', 'in')).not.toThrow();
  });
});

describe('markSucceeded', () => {
  it('books once, however often the provider says so', async () => {
    const row: Record<string, unknown> = { id: 'i', companyId: 'c', status: 'pending', direction: 'in', method: 'momo', purpose: 'shop-order', amount: 100n, accountId: 'a', providerRef: 'p1', metadata: {} };
    const set = (patch: object) => ({
      where: () => {
        Object.assign(row, patch);
        return Object.assign(Promise.resolve(), { returning: async () => [{ ...row }] });
      },
    });
    const tx = { select: () => ({ from: () => ({ where: () => ({ for: async () => [{ ...row }] }) }) }), update: () => ({ set }), transaction: (fn: () => unknown) => fn() };
    const apply = vi.fn();
    const none = {} as never;
    const service = new PaymentsService(
      { withTx: (fn: (t: unknown) => unknown) => fn(tx) } as never,
      { now: () => new Date(), today: () => '2026-12-23' } as never,
      none,
      { record: vi.fn() } as never,
      none,
      none,
      none,
      { get: () => ({ apply }) } as never,
      none,
      none,
    );
    await service.markSucceeded('i', { providerRef: 'p1' });
    await service.markSucceeded('i', { providerRef: 'p1' });
    expect(apply).toHaveBeenCalledTimes(1);
    expect(row.status).toBe('succeeded');
    expect(row.appliedAt).toBeInstanceOf(Date);
  });
});

describe('webhooks', () => {
  it('queues a delivery once and refuses a forged one', async () => {
    const attempt = { id: reference, companyId: 'c', provider: 'momo', createdAt: new Date() };
    const stored = new Set<string>();
    const tx = {
      insert: () => ({
        values: (v: { dedupeKey: string }) => ({
          onConflictDoNothing: () => ({
            returning: async () => {
              if (stored.has(v.dedupeKey)) return [];
              stored.add(v.dedupeKey);
              return [{ id: 'e' }];
            },
          }),
        }),
      }),
    };
    const sim = new SimulatorProvider('secret');
    const enqueue = vi.fn();
    const service = new WebhooksService(
      { select: () => ({ from: () => ({ where: async () => [attempt] }) }) } as never,
      { withTx: (fn: (t: unknown) => unknown) => (CompanyContext.require(), fn(tx)) } as never,
      { payment: async () => ({ adapter: sim }) } as never,
      { enqueue } as never,
      {} as never,
      {} as never,
    );
    const raw = JSON.stringify({ reference });
    const hook = { raw, body: JSON.parse(raw), query: {}, headers: { [SIM_HEADER]: sim.sign(raw) } };
    await service.receive('momo', hook);
    await service.receive('momo', hook);
    expect(enqueue).toHaveBeenCalledTimes(1);
    await expect(service.receive('momo', { ...hook, headers: { [SIM_HEADER]: 'x' } })).rejects.toThrow();
    expect(enqueue).toHaveBeenCalledTimes(1);
  });
});

describe('simulator round trip', () => {
  it('goes pending, then succeeds or fails when due', async () => {
    let now = 1_000;
    const sim = new SimulatorProvider('secret', { delayMs: '100', feeBps: '100' }, () => now);
    const request = { reference, amount: 5_000n, currency: 'RWF' };
    const ok = await sim.collect({ ...request, phone: '0788123451' });
    const bad = await sim.collect({ ...request, phone: '0788123450' });
    expect((await sim.status(ok.providerRef)).status).toBe('pending');
    now += 100;
    expect(await sim.status(ok.providerRef)).toMatchObject({ status: 'succeeded', fee: 50n });
    expect((await sim.status(bad.providerRef)).status).toBe('failed');
  });
});

describe('statements', () => {
  it('reads CSV and MT940 into signed amounts', () => {
    expect(csvStatement.parse('Date;Description;Debit;Credit\n01/12/2026;"Fee; monthly";500;\n2026-12-02;Rent;;250,000')).toEqual([
      { date: '2026-12-01', description: 'Fee; monthly', amount: -500n },
      { date: '2026-12-02', description: 'Rent', amount: 250_000n },
    ]);
    expect(mt940Statement.parse(':20:X\n:61:2612011201C250000,NTRFREF1\n:86:MoMo abc\n:61:261202D500,00NCHGFEE\n-}')).toEqual([
      { date: '2026-12-01', description: 'MoMo abc REF1', amount: 250_000n },
      { date: '2026-12-02', description: 'FEE', amount: -500n },
    ]);
  });
});
