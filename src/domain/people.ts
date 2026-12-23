// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
import { z } from "zod";
import type { RoleGrants } from "./permissions.js";
import { Base, DepartmentId, Id, IsoDate, IsoDateTime, OperatingDepartment, Phone, Slug, EntityLink, Money } from "./common.js";

export const RoleSlug = z.enum([
  "ceo",
  "system-admin",
  "finance-manager",
  "accountant",
  "department-manager",
  "department-staff",
  "door-staff",
  "auditor",
]);
export type RoleSlug = z.infer<typeof RoleSlug>;

export const ROLE_LABELS: Record<RoleSlug, string> = {
  ceo: "CEO / Owner",
  "system-admin": "System admin",
  "finance-manager": "Finance manager",
  accountant: "Accountant",
  "department-manager": "Department manager",
  "department-staff": "Department staff",
  "door-staff": "Door staff",
  auditor: "Auditor",
};

export const User = Base.extend({
  slug: Slug,
  name: z.string().min(2),
  email: z.email(),
  phone: Phone,
  role: RoleSlug,
  /** Required for department-manager, department-staff and door-staff. */
  department: OperatingDepartment.optional(),
  title: z.string(),
  status: z.enum(["active", "invited", "suspended"]),
  mfa: z.boolean(),
  managerId: Id.optional(),
  /** Overrides the role's approval limit when set. */
  approvalLimit: Money.optional(),
  /** Auditor access end (inclusive). */
  accessEndsAt: IsoDate.optional(),
  lastLoginAt: IsoDateTime.optional(),
  /** Last time an invite was (re)sent; invites expire 7 days after. Falls back to createdAt. */
  invitedAt: IsoDateTime.optional(),
});
export type User = z.infer<typeof User>;

export const Role = z.object({
  id: RoleSlug,
  name: z.string(),
  description: z.string(),
  approvalLimit: Money.nullable(), // null = unlimited, 0 = cannot approve
  system: z.boolean(),
  /** Matrix cells changed on S55; missing modules use the default MATRIX. */
  grants: z.custom<RoleGrants>().optional(),
});
export type Role = z.infer<typeof Role>;

export const LoginEvent = Base.extend({
  userId: Id,
  at: IsoDateTime,
  ip: z.string(),
  device: z.string(),
  success: z.boolean(),
});
export type LoginEvent = z.infer<typeof LoginEvent>;

export const Delegation = Base.extend({ fromId: Id, toId: Id, start: IsoDate, end: IsoDate });
export type Delegation = z.infer<typeof Delegation>;

export const NotificationType = z.enum(["approval", "payment", "overdue", "reminder", "system", "mention", "deadline", "stock"]);
export const Notification = Base.extend({
  userId: Id,
  type: NotificationType,
  module: DepartmentId.or(z.enum(["operations", "compliance"])),
  title: z.string(),
  body: z.string(),
  href: z.string().startsWith("/"),
  readAt: IsoDateTime.optional(),
  /** Hidden from the inbox until then (S53 snooze). */
  snoozedUntil: IsoDateTime.optional(),
  /** Moved to the Done tab. */
  doneAt: IsoDateTime.optional(),
});
export type Notification = z.infer<typeof Notification>;

export const AuditAction = z.enum([
  "create", "view", "update", "approve", "reject", "delete", "login", "export",
  "sign-in-failed", "permission-change", "import", "pay", "transfer", "post", "file",
]);
export type AuditAction = z.infer<typeof AuditAction>;

/**
 * Append-only audit record (S56). The chain fields (seq, prevHash, hash) are set by
 * `domain/audit.ts` `appendAudit()`; editing any field of any chained event breaks `verifyChain()`.
 */
export const AuditEvent = Base.extend({
  /** User id, or "system" for automated jobs (bank feed, scheduler). */
  actorId: Id,
  action: AuditAction,
  entity: EntityLink,
  entityRef: z.string(),
  summary: z.string(),
  diff: z.record(z.string(), z.tuple([z.unknown(), z.unknown()])).optional(),
  at: IsoDateTime,
  ip: z.string(),
  /** Permission module the event belongs to (Module in permissions.ts). */
  module: z.string().optional(),
  risk: z.enum(["high", "medium", "low"]).optional(),
  device: z.string().optional(),
  city: z.string().optional(),
  sessionId: Id.optional(),
  /** Whole-record snapshots for "Before / After" (diff stays the compact field list). */
  before: z.record(z.string(), z.unknown()).optional(),
  after: z.record(z.string(), z.unknown()).optional(),
  reason: z.string().optional(),
  /** Users affected by a permission change. */
  affects: z.array(Id).optional(),
  /** Acting on behalf of (delegation): the absent approver's id. */
  onBehalfOf: Id.optional(),
  seq: z.number().int().nonnegative().optional(),
  prevHash: z.string().optional(),
  hash: z.string().optional(),
});
export type AuditEvent = z.infer<typeof AuditEvent>;

/** A signed-in device (S58 security, S54 user detail). */
export const Session = z.object({
  id: Id,
  userId: Id,
  device: z.string(),
  browser: z.string(),
  os: z.string(),
  place: z.string(),
  ip: z.string(),
  startedAt: IsoDateTime,
  lastSeenAt: IsoDateTime,
  trusted: z.boolean(),
  /** The session this browser is using (demo: the newest one of the signed-in user). */
  current: z.boolean().optional(),
});
export type Session = z.infer<typeof Session>;
