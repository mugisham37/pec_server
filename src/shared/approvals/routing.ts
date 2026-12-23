import type { ApprovalRule } from '../../domain/operations.js';
import type { RoleSlug } from '../../domain/people.js';
import { approvalLimit, approvalThreshold, APPROVER_LADDER, resolveApprovalRoute, type ApprovalRouteInput } from '../../domain/rules.js';

/** Company limits by role: null = unlimited; a missing role uses the built-in default. */
export type RoleLimits = Partial<Record<RoleSlug, number | null>>;

/** Domain route, extended until the last step's company limit covers the amount. [] = no approval needed. */
export function approvalRoute(input: ApprovalRouteInput, rules: ApprovalRule[], limits: RoleLimits = {}): RoleSlug[] {
  const threshold = approvalThreshold(input.subject);
  if (threshold > 0 && input.amount <= threshold) return [];
  const route = resolveApprovalRoute(input, rules);
  // Above the threshold somebody else must still approve (e.g. the CEO asking with a CEO-only rule).
  if (!route.length) route.push([...APPROVER_LADDER].reverse().find((r) => r !== input.requesterRole)!);
  const covers = (role: RoleSlug) => {
    const limit = role in limits ? limits[role] : approvalLimit(role);
    return limit === null || (limit !== undefined && input.amount <= limit);
  };
  for (let i = APPROVER_LADDER.indexOf(route.at(-1)!) + 1; !covers(route.at(-1)!) && i < APPROVER_LADDER.length; i++) {
    const role = APPROVER_LADDER[i];
    if (role !== input.requesterRole && !route.includes(role)) route.push(role);
  }
  return route;
}

/** Plain-language problems with a rule set; empty = publishable (same as pec_web S37). */
export function ruleProblems(rules: ApprovalRule[]): string[] {
  const out: string[] = [];
  if (rules.filter((r) => r.fallback).length !== 1) out.push('Keep exactly one fallback rule.');
  for (const r of rules) {
    if (!r.name.trim()) out.push('Give the rule a name.');
    else if (!r.steps.length) out.push('Add at least one approval step.');
    else if (r.conditions.some((c) => (c.field === 'amount' ? c.value <= 0 : !c.value.length))) out.push('Complete every condition.');
    else if (new Set(r.steps).size !== r.steps.length) out.push("A person can't approve twice in the same path.");
    else if (r.escalateHours <= r.reminderHours) out.push('Escalation must be later than the reminder.');
  }
  return out;
}
