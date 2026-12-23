import type { ApprovalRule } from '../../domain/operations.js';
import { approvalRoute, ruleProblems } from './routing.js';

const rule = (steps: ApprovalRule['steps']): ApprovalRule => ({
  id: 'r', subject: 'requisition', order: 0, name: 'All', enabled: true, fallback: true, conditions: [], steps,
  reminderHours: 24, escalateHours: 48, escalateTo: 'ceo', requireRejectComment: true, quotesAbove: null,
});
const input = { subject: 'requisition' as const, department: 'events' as const, requesterRole: 'department-staff' as const };

describe('approval routing', () => {
  it('climbs the ladder until a limit covers the amount', () => {
    expect(approvalRoute({ ...input, amount: 6_000_000 }, [rule(['department-manager'])])).toEqual(['department-manager', 'finance-manager', 'ceo']);
  });
  it('honours a lowered company limit', () => {
    expect(approvalRoute({ ...input, amount: 500_000 }, [rule(['department-manager'])], { 'department-manager': 100_000 })).toEqual(['department-manager', 'finance-manager']);
  });
  it('never routes to the requester role', () => {
    expect(approvalRoute({ ...input, amount: 1_000, requesterRole: 'ceo' }, [rule(['ceo'])])).toEqual(['finance-manager']);
  });
  it('needs nothing below the subject threshold', () => {
    expect(approvalRoute({ ...input, subject: 'refund', amount: 200_000 }, [])).toEqual([]);
  });
  it('wants exactly one fallback rule', () => expect(ruleProblems([])).toEqual(['Keep exactly one fallback rule.']));
});
