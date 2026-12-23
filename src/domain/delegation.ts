// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/**
 * S58 out-of-office delegation. The stand-in approves up to the LOWER of the two limits,
 * never their own requests, and every action is logged "on behalf of" the absent approver.
 */
import { check, type CanContext, type Check, type PermissionUser } from "./permissions.js";
import type { Delegation } from "./people.js";
import { approvalLimit } from "./rules.js";

const limitOf = (u: PermissionUser) => (u.approvalLimit !== undefined ? u.approvalLimit : approvalLimit(u.role));
/** null = unlimited; undefined = can't approve. */
export function lowerLimit(a: number | null | undefined, b: number | null | undefined): number | null | undefined {
  if (a === undefined || b === undefined) return undefined;
  if (a === null) return b;
  if (b === null) return a;
  return Math.min(a, b);
}

/** Delegation active for the stand-in on `date` (inclusive). */
export function activeDelegation(delegations: readonly Delegation[], fromId: string, toId: string, date: string): Delegation | undefined {
  return delegations.find((d) => d.fromId === fromId && d.toId === toId && d.start <= date && date <= d.end);
}

export type DelegatedCheck = (Check & { limit?: number | null }) & { onBehalfOf: string };
/**
 * Can `delegate` approve on behalf of `absent`? Uses the absent user's approval grant
 * (scope, department) and the lower limit. Self-approval is checked against the delegate.
 */
export function checkOnBehalf(absent: PermissionUser, delegate: PermissionUser, ctx: CanContext & { amount: number }): DelegatedCheck {
  if (delegate.status !== "active") return { ok: false, reason: "inactive", onBehalfOf: absent.id };
  if (ctx.requesterId && ctx.requesterId === delegate.id) return { ok: false, reason: "self-approval", onBehalfOf: absent.id };
  const limit = lowerLimit(limitOf(absent), limitOf(delegate) ?? 0);
  const base = check({ ...absent, approvalLimit: limit === null ? undefined : (limit ?? 0) }, "approvals", "approve", ctx);
  if (!base.ok) return { ...base, onBehalfOf: absent.id };
  return { ok: true, limit, onBehalfOf: absent.id };
}

/** Audit fields for an action taken by a stand-in. */
export const onBehalfAudit = (absent: { id: string; name: string }) => ({ onBehalfOf: absent.id, reason: `On behalf of ${absent.name} (out of office)` });
