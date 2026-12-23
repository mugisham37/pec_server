import { lowerLimit } from '../domain/delegation.js';
import { approvalLimit } from '../domain/rules.js';
import type { RoleSlug } from '../domain/people.js';

export type Delegator = { id: string; name: string; role: RoleSlug; departmentId: string | null; approvalLimit: number | null | undefined; status: string };
export type Away = { userId: string; to: string };
export type DelegateChoice = { id: string; name: string; role: RoleSlug; limit: number | null | undefined; lower: boolean; disabledReason?: string };

/** null = unlimited, undefined = cannot approve. */
export const limitOf = (u: Pick<Delegator, 'role' | 'approvalLimit'>) => (u.approvalLimit !== undefined ? u.approvalLimit : approvalLimit(u.role));

const CANNOT_STAND_IN: RoleSlug[] = ['door-staff', 'department-staff', 'auditor'];

/** Who can stand in for `from` on `on`: never themselves. The stand-in gets the LOWER of the two limits. */
export function delegateChoices(from: Delegator, users: Delegator[], away: Away[], on: string): DelegateChoice[] {
  const mine = limitOf(from);
  return users
    .filter((u) => u.id !== from.id && u.status === 'active' && !CANNOT_STAND_IN.includes(u.role))
    .filter((u) => from.role !== 'department-manager' || u.departmentId === from.departmentId || u.role === 'ceo' || u.role === 'finance-manager')
    .map((u) => {
      const theirs = limitOf(u);
      const until = away.find((a) => a.userId === u.id && a.to >= on)?.to;
      return {
        id: u.id,
        name: u.name,
        role: u.role,
        limit: lowerLimit(mine, theirs === undefined ? 0 : theirs),
        lower: theirs === undefined || theirs === 0 || (mine !== undefined && (mine === null ? theirs !== null : theirs !== null && theirs < mine)),
        ...(until && { disabledReason: `away until ${until}` }),
      };
    })
    .sort((a, b) => Number(a.lower) - Number(b.lower) || a.name.localeCompare(b.name));
}
