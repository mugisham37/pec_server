import { describe, expect, it } from 'vitest';
import { rentSchedule } from '../domain/rules.js';
import type { Book } from './book.repository.js';
import { dueLateFees } from './late-fees.service.js';
import * as v from './views.js';

const landlord = { id: 'l', slug: 'll', name: 'LL', commissionBps: 1000, paymentDay: 10 };
const book = (payments: { amount: bigint; paidOn: string; rentInvoiceId: string }[] = []) =>
  ({
    landlords: [landlord],
    properties: [{ id: 'p', landlordId: 'l', commissionBps: null, status: 'active' }],
    units: [{ id: 'u', propertyId: 'p', hold: null }],
    leases: [{ id: 's', unitId: 'u', status: 'active', start: '2026-12-01', end: '2027-11-30', lateFee: null }],
    invoices: [
      { id: 'd', leaseId: 's', period: '2026-12', amount: 700_000n, dueDate: '2026-12-01', kind: 'deposit' },
      { id: 'r', leaseId: 's', period: '2026-12', amount: 350_000n, dueDate: '2026-12-05', kind: 'rent' },
    ],
    payments: payments.map((p) => ({ ...p, leaseId: 's', ref: 'PAY-1' })),
    tickets: [],
    payouts: [],
    rates: [],
    commissions: [],
  }) as unknown as Book;

describe('rent rules', () => {
  it('allocates oldest first and keeps the deposit out of the statement', () => {
    const asOf = '2026-12-21';
    const lines = v.allocate(v.leaseOpenItems(book(), 's', asOf), 900_000n);
    expect(lines.map((l) => [l.item.id, l.amount])).toEqual([['d', 700_000n], ['r', 200_000n]]);
    const paid = book(lines.map((l) => ({ amount: l.amount, paidOn: asOf, rentInvoiceId: l.item.id })));
    expect(v.leaseArrears(paid, 's', asOf).overdue).toBe(150_000n);
    const statement = v.landlordStatement(paid, landlord as never, '2026-12', asOf);
    expect([statement.collected, statement.commission, statement.owed]).toEqual([200_000n, 20_000n, 180_000n]);
  });

  it('charges a late fee on unpaid rent only, after the grace period', () => {
    expect(dueLateFees(book(), '2026-12-15')).toEqual([]);
    expect(dueLateFees(book(), '2026-12-16')).toEqual([{ leaseId: 's', period: '2026-12', amount: 17_500n }]);
  });

  it('schedules one charge per month', () => {
    expect(rentSchedule({ start: '2026-12-01', end: '2027-11-30', rent: 350_000, frequency: 'monthly', dueDay: 5 })).toHaveLength(12);
  });

  it('guards deal stages', () => {
    const deal = { stage: 'under-contract' as const, price: 100n, agreedPrice: 100n, paid: 40n, buyer: 'B', agreementDocument: 'a' };
    expect(v.dealMoveError(deal, 'completed', { titleTransferOn: '2026-12-01' }, '2026-12-21')).toContain('still owes');
  });
});
