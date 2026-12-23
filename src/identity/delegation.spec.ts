import { delegateChoices, type Delegator } from './delegation.js';

const user = (id: string, role: Delegator['role'], approvalLimit?: number | null, departmentId: string | null = null): Delegator => ({
  id,
  name: id,
  role,
  departmentId,
  approvalLimit,
  status: 'active',
});

describe('delegateChoices', () => {
  const me = user('me', 'finance-manager', 5_000_000);
  const others = [me, user('ceo', 'ceo', null), user('mgr', 'department-manager', 2_000_000), user('staff', 'department-staff')];

  it('excludes yourself and roles that cannot stand in', () => {
    expect(delegateChoices(me, others, [], '2026-12-21').map((c) => c.id)).toEqual(['ceo', 'mgr']);
  });

  it('gives the stand-in the lower of the two limits and flags a lower one', () => {
    const [ceo, mgr] = delegateChoices(me, others, [], '2026-12-21');
    expect(ceo).toMatchObject({ limit: 5_000_000, lower: false });
    expect(mgr).toMatchObject({ limit: 2_000_000, lower: true });
  });

  it('disables someone who is away', () => {
    expect(delegateChoices(me, others, [{ userId: 'ceo', to: '2026-12-30' }], '2026-12-21')[0].disabledReason).toBe('away until 2026-12-30');
  });
});
