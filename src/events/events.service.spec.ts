import { describe, expect, it } from 'vitest';
import { closeChecklist, needsCloseReason, parseScan, qrToken, slugFor, splitVat, ticketCode, verdict, verifyQr, type Snapshot } from './events.rules.js';

const ticket = { id: '0190b3c4-0000-7000-8000-000000000001', companyId: 'c', eventId: 'e', code: 'TKT-AB-23456789' };

describe('event rules', () => {
  it('splits VAT out of the inclusive total', () => {
    expect(splitVat(60_000n)).toEqual({ net: 50_847n, vat: 9_153n });
  });

  it('keeps reserved words out of slugs', () => {
    expect(slugFor('Sell', [])).toBe('sell-event');
    expect(slugFor('Jazz Night', ['jazz-night'])).toBe('jazz-night-2');
  });

  it('accepts only its own QR signature', () => {
    const scan = parseScan(qrToken('secret', ticket));
    if (!('signature' in scan)) throw new Error('not a token');
    expect(verifyQr('secret', ticket, scan.signature)).toBe(true);
    expect(verifyQr('other', ticket, scan.signature)).toBe(false);
    expect(verifyQr('secret', { ...ticket, eventId: 'x' }, scan.signature)).toBe(false);
    expect(parseScan(` ${ticketCode('Jazz Night').toLowerCase()} `)).toHaveProperty('code');
  });

  it('orders the door verdicts', () => {
    const base = {
      eventId: 'e',
      ticket: { eventId: 'e', status: 'valid' },
      saleStatus: 'paid',
      used: false,
      startsAt: new Date('2026-12-21T09:00:00+02:00'),
      doorsOpenedAt: null,
      typeGate: 'Gate 2',
      gate: 'Gate 2',
      now: new Date('2026-12-21T09:00:00+02:00'),
    };
    expect(verdict(base)).toBe('valid');
    expect(verdict({ ...base, used: true })).toBe('already-used');
    expect(verdict({ ...base, gate: 'Gate 1' })).toBe('wrong-gate');
    expect(verdict({ ...base, saleStatus: 'pending' })).toBe('unpaid');
    expect(verdict({ ...base, now: new Date('2026-12-21T07:00:00+02:00') })).toBe('not-yet-open');
  });

  it('blocks closing on a missing receipt and asks to explain an overspend', () => {
    const ev = { id: 'e', capacity: 10, status: 'completed' as const, startsAt: new Date(0), endsAt: new Date(0) };
    const snapshot: Snapshot = {
      types: [],
      sales: [],
      checkIns: [],
      budget: [],
      bills: [{ id: 'b', ref: 'BILL-1', sourceId: 'e', description: 'Generator', ledgerCode: '5300', net: 5n, status: 'paid', supplierName: 'X', receipted: false }],
    };
    expect(closeChecklist(ev, snapshot, [], new Date()).filter((i) => i.state === 'blocked').map((i) => i.id)).toEqual(['receipts']);
    expect(needsCloseReason({ net: 1n, costs: [{ budget: 100n, actual: 111n }] })).toBe(true);
    expect(needsCloseReason({ net: 1n, costs: [{ budget: 100n, actual: 110n }] })).toBe(false);
  });
});
