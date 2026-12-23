import { fundBalance } from './associations.service.js';
import { escalated, poolShare } from './billing.service.js';
import { needsRequisition } from '../maintenance.service.js';
import { coAgentShare } from '../deals.service.js';
import { agentStarts } from './market.service.js';
import { rentalTax } from './owners.service.js';
import { noticeDays, settle, stageFor } from './tenancy.service.js';

describe('rental rules', () => {
  it('takes unpaid charges from the deposit first, then damage', () => {
    expect(settle(700n, 200n, 100n)).toEqual({ paidArrears: 200n, kept: 100n, refund: 400n, stillOwed: 0n });
    expect(settle(300n, 400n, 100n)).toEqual({ paidArrears: 300n, kept: 0n, refund: 0n, stillOwed: 200n });
  });
  it('moves collection stages with days late', () => {
    expect([1, 3, 14, 30, 60].map(stageFor)).toEqual([undefined, 'reminder', 'demand', 'final-notice', 'legal']);
  });
  it('knows notice periods', () => {
    expect(noticeDays('vacate', 45)).toBe(45);
    expect(noticeDays('rent-change')).toBe(60);
  });
  it('splits a pool and escalates rent', () => {
    expect(poolShare(90_000n, 'size', 60, 180, 3)).toBe(30_000n);
    expect(poolShare(90_000n, 'equal', 60, 180, 4)).toBe(22_500n);
    expect(escalated(350_000n, { type: 'percent', value: 5 })).toBe(367_500n);
    expect(escalated(350_000n, { type: 'step', value: 20_000 })).toBe(370_000n);
  });
  it('estimates rental income tax', () => {
    expect(rentalTax(360_000n)).toBe(0n);
    expect(rentalTax(2_000_000n)).toBe(164_000n);
    expect(rentalTax(4_000_000n)).toBe(464_000n);
  });
  it('asks for a requisition only when the owner has not already allowed the landlord-charged cost', () => {
    expect(needsRequisition(400_000n, 'pec', undefined)).toBe(false);
    expect(needsRequisition(600_000n, 'landlord', undefined)).toBe(true);
    expect(needsRequisition(600_000n, 'landlord', 700_000n)).toBe(false);
    expect(needsRequisition(800_000n, 'landlord', 700_000n)).toBe(true);
    expect(needsRequisition(600_000n, 'pec', 700_000n)).toBe(true);
  });
  it('offers viewing times from weekly hours and exceptions', () => {
    const monday = '2027-01-04';
    const agent = { assigneeId: 'a', from: '09:00', to: '11:30' };
    expect(agentStarts([], monday)).toEqual(['10:00', '14:00', '16:00']);
    expect(agentStarts([], '2027-01-03')).toEqual([]);
    expect(agentStarts([{ ...agent, weekday: 1 }], monday)).toEqual(['09:00', '10:00']);
    expect(agentStarts([{ ...agent, weekday: 2 }], monday)).toEqual([]);
    expect(agentStarts([{ ...agent, weekday: 1 }, { ...agent, date: monday, off: true }], monday)).toEqual([]);
    expect(agentStarts([{ ...agent, date: monday, from: '13:00', to: '14:00' }], monday)).toEqual(['13:00']);
  });
  it('splits a co-agent share', () => {
    expect(coAgentShare(1_000_000n, 40)).toBe(400_000n);
    expect(coAgentShare(333n, 50)).toBe(166n);
  });
});

describe("owners' reserve fund", () => {
  it('counts paid contributions less expenses', () => {
    expect(fundBalance([{ status: 'paid', amount: 100n }, { status: 'due', amount: 50n }], [{ amount: 30n }])).toBe(70n);
  });
});
