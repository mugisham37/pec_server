// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/**
 * Role × module permission matrix (S55, corrected) and the single `can()` check.
 * Levels: none < view < own < department < edit < full, plus action flags.
 */
import type { OperatingDepartment } from "./common.js";
import type { RoleSlug, User } from "./people.js";
import { approvalLimit } from "./rules.js";

export const LEVELS = ["none", "view", "own", "department", "edit", "full"] as const;
export type Level = (typeof LEVELS)[number];
export const levelRank = (l: Level) => LEVELS.indexOf(l);

export const MODULES = [
  "real-estate", "events", "ecommerce",
  "transactions", "invoices", "accounts", "budgets", "reconciliation", "reports",
  "requisitions", "approvals",
  "taxes", "contracts",
  "documents", "notifications", "audit-log", "parties",
  "users", "settings", "settings.company", "settings.taxes",
] as const;
export type Module = (typeof MODULES)[number];

export const MODULE_LABELS: Record<Module, string> = {
  "real-estate": "Real estate", events: "Events & ticketing", ecommerce: "E-commerce",
  transactions: "Income & expenses", invoices: "Invoices & bills", accounts: "Bank accounts & balances",
  budgets: "Budgets", reconciliation: "Reconciliation & month-end close", reports: "Reports",
  requisitions: "Requisitions", approvals: "Approvals", taxes: "Taxes", contracts: "Contracts",
  documents: "Documents", notifications: "Notifications", "audit-log": "Audit log", parties: "People",
  users: "Users & roles", settings: "Settings",
  "settings.company": "Company profile, departments & numbering", "settings.taxes": "Tax settings",
};

export type Action = "view" | "create" | "edit" | "delete" | "approve" | "export" | "check-in" | "sell";
export type Grant = {
  level: Level;
  /** Limits a plain "view" to the user's department or own records. */
  scope?: "department" | "own";
  approve?: boolean;
  export?: boolean;
  delete?: boolean;
  checkIn?: boolean;
  sell?: boolean;
};

/** "edit+ax" → level edit with approve and export. Flags: a approve, x export, d delete, c check-in, s sell; "@d"/"@o" scope. */
function g(spec: string): Grant {
  const [lv, flags = ""] = spec.split("+");
  const [level, scope] = lv.split("@") as [Level, string | undefined];
  return {
    level,
    ...(scope === "d" ? { scope: "department" as const } : scope === "o" ? { scope: "own" as const } : {}),
    ...(flags.includes("a") && { approve: true }),
    ...(flags.includes("x") && { export: true }),
    ...(flags.includes("d") && { delete: true }),
    ...(flags.includes("c") && { checkIn: true }),
    ...(flags.includes("s") && { sell: true }),
  };
}
const row = (specs: Record<Module, string>) =>
  Object.fromEntries(Object.entries(specs).map(([m, s]) => [m, g(s)])) as Record<Module, Grant>;
const all = (spec: string, overrides: Partial<Record<Module, string>> = {}) =>
  row({ ...(Object.fromEntries(MODULES.map((m) => [m, spec])) as Record<Module, string>), ...overrides });

export const MATRIX: Record<RoleSlug, Record<Module, Grant>> = {
  ceo: all("full+adxcs", {
    accounts: "full+dx", reconciliation: "view+ax", reports: "view+x", approvals: "view+a",
    taxes: "edit+ax", documents: "full+dx", notifications: "own", users: "full+d", settings: "edit", "audit-log": "view+x",
    "settings.company": "edit", "settings.taxes": "edit",
    parties: "full+dx",
  }),
  "system-admin": all("none", {
    "real-estate": "view", events: "view", ecommerce: "view", documents: "view+d",
    notifications: "own", users: "full+d", settings: "edit", "audit-log": "view",
    "settings.company": "edit", "settings.taxes": "view", parties: "view+dx",
  }),
  "finance-manager": all("none", {
    "real-estate": "view+x", events: "view+x", ecommerce: "view+x",
    transactions: "full+adx", invoices: "full+adx", accounts: "edit+x", budgets: "edit+ax",
    reconciliation: "edit+x", reports: "view+x", requisitions: "edit+x", approvals: "view+a",
    taxes: "edit+x", contracts: "edit+x", documents: "edit+x", notifications: "own",
    users: "view", settings: "edit", "audit-log": "view",
    "settings.company": "view", "settings.taxes": "edit", parties: "view+x",
  }),
  accountant: all("none", {
    "real-estate": "view", events: "view", ecommerce: "view",
    transactions: "edit+x", invoices: "edit+x", accounts: "view+x", budgets: "view",
    reconciliation: "edit", reports: "view+x", requisitions: "own", taxes: "edit",
    contracts: "view", documents: "edit", notifications: "own",
    "audit-log": "view@o", "settings.taxes": "view", parties: "view",
  }),
  "department-manager": all("none", {
    "real-estate": "department+dx", events: "department+dxcs", ecommerce: "department+dx",
    transactions: "view@d", invoices: "department", budgets: "view@d", reports: "view@d",
    requisitions: "department", approvals: "view@d+a", contracts: "department",
    documents: "department", notifications: "own", users: "view@d", "audit-log": "view@o", parties: "edit+dx",
  }),
  "department-staff": all("none", {
    "real-estate": "department", events: "department+cs", ecommerce: "department",
    requisitions: "own", contracts: "view@d", documents: "own", notifications: "own", "audit-log": "view@o", parties: "edit",
  }),
  "door-staff": all("none", { events: "view@d+cs", notifications: "own", "audit-log": "view@o" }),
  auditor: all("view+x", { approvals: "view", notifications: "own", users: "none", settings: "view" }),
};

const OPERATING: readonly Module[] = ["real-estate", "events", "ecommerce"];
const DEPARTMENT_BOUND: readonly RoleSlug[] = ["department-manager", "department-staff", "door-staff"];

/** The company's saved S55 cells for the user's role; missing modules use the default MATRIX. */
export type RoleGrants = Partial<Record<Module, Grant>>;
/** Saved cell, else the default matrix. */
export function roleGrant(role: RoleSlug, module: Module, grants?: RoleGrants): Grant {
  return grants?.[module] ?? MATRIX[role][module];
}

/** Effective grant: department-bound roles see nothing of other departments' modules. */
export function grantFor(user: Pick<User, "role" | "department">, module: Module, grants?: RoleGrants): Grant {
  const grant = roleGrant(user.role, module, grants);
  if (DEPARTMENT_BOUND.includes(user.role) && OPERATING.includes(module) && module !== user.department) return { level: "none" };
  return grant;
}

export type CanContext = {
  /** Amount for approve checks (RWF). */
  amount?: number;
  /** Department the record belongs to. */
  department?: string;
  /** Creator/assignee of the record, for "own" scope. */
  ownerId?: string;
  /** Who asked for the thing being approved. */
  requesterId?: string;
  /** Today's Kigali date (Clock.today()); required so access expiry can never be skipped. */
  asOf: string;
  /** Saved grants of the user's role in this company. */
  grants?: RoleGrants;
};
export type Denial = "inactive" | "expired" | "no-access" | "read-only" | "not-owner" | "other-department" | "over-limit" | "self-approval";
export type Check = { ok: true } | { ok: false; reason: Denial; limit?: number };

const deny = (reason: Denial, limit?: number): Check => ({ ok: false, reason, ...(limit !== undefined && { limit }) });
const OK: Check = { ok: true };

export type PermissionUser = Pick<User, "id" | "role" | "department" | "status" | "accessEndsAt" | "approvalLimit">;

/** Why `can()` answers the way it does, for disabled-button tooltips. */
export function check(user: PermissionUser, module: Module, action: Action, ctx: CanContext): Check {
  if (user.status !== "active") return deny("inactive");
  if (user.role === "auditor" && user.accessEndsAt && user.accessEndsAt < ctx.asOf) return deny("expired");
  const grant = grantFor(user, module, ctx.grants);
  const rank = levelRank(grant.level);
  if (rank === 0) return deny("no-access");

  const scope = grant.scope ?? (grant.level === "own" ? "own" : grant.level === "department" ? "department" : undefined);
  if (scope === "department" && ctx.department && user.department && ctx.department !== user.department) return deny("other-department");
  if (scope === "own" && ctx.ownerId && ctx.ownerId !== user.id) return deny("not-owner");

  switch (action) {
    case "view":
      return OK;
    case "export":
      return grant.export ? OK : deny("no-access");
    case "create":
    case "edit":
      return rank >= levelRank("own") ? OK : deny("read-only");
    case "delete":
      return grant.delete || grant.level === "full" ? OK : deny(rank >= levelRank("own") ? "no-access" : "read-only");
    case "check-in":
      return grant.checkIn ? OK : deny("no-access");
    case "sell":
      return grant.sell ? OK : deny("no-access");
    case "approve": {
      if (!grant.approve) return deny("no-access");
      if (ctx.requesterId && ctx.requesterId === user.id) return deny("self-approval");
      const limit = user.approvalLimit ?? approvalLimit(user.role);
      if (limit === undefined) return deny("no-access");
      if (limit !== null && ctx.amount !== undefined && ctx.amount > limit) return deny("over-limit", limit);
      return OK;
    }
  }
}

/** The one permission check. Pure; unit-tested. */
export function can(user: PermissionUser | null | undefined, module: Module, action: Action, ctx: CanContext): boolean {
  return !!user && check(user, module, action, ctx).ok;
}

/** Role that grants access to a module, shown in NoAccess ("Ask … to give you access"). */
export function moduleOwnerRole(module: Module): RoleSlug {
  if (OPERATING.includes(module)) return "department-manager";
  if (module === "settings.taxes") return "finance-manager";
  if (module === "users" || module === "settings" || module === "settings.company" || module === "audit-log") return "system-admin";
  if (module === "approvals" || module === "requisitions" || module === "notifications") return "ceo";
  return "finance-manager";
}

/** Department that owns an operating module (for picking the right manager). */
export function moduleDepartment(module: Module): OperatingDepartment | undefined {
  return OPERATING.includes(module) ? (module as OperatingDepartment) : undefined;
}

/* ------------------------------------------------------------ admin guards (S54, S55) */

export const LAST_ADMIN = "PEC needs at least one active System admin.";
export const SELF_LOCKOUT = "You can't remove your own access to users and roles.";
type GuardUser = PermissionUser & { name?: string };

/**
 * Why a change to one user (role, status) must be blocked, or undefined when it is safe.
 * Blocks removing the last active System admin and the actor locking themself out.
 */
export function userChangeError(users: readonly GuardUser[], actorId: string, targetId: string, next: Partial<Pick<User, "role" | "status">>, asOf: string, saved: Partial<Record<RoleSlug, RoleGrants>> = {}): string | undefined {
  const target = users.find((u) => u.id === targetId);
  if (!target) return undefined;
  const after = { ...target, ...next };
  const isAdmin = (u: GuardUser) => u.role === "system-admin" && u.status === "active";
  if (isAdmin(target) && !isAdmin(after) && !users.some((u) => u.id !== targetId && isAdmin(u))) return LAST_ADMIN;
  if (targetId === actorId && !can(after, "users", "edit", { asOf, grants: saved[after.role] })) return SELF_LOCKOUT;
  return undefined;
}

/**
 * Why a matrix change must be blocked: the actor's own role would lose edit on users,
 * or no role would keep it. `next` is the full set of saved grants after the change.
 */
export function matrixChangeError(next: Partial<Record<RoleSlug, RoleGrants>>, actor: PermissionUser, asOf: string): string | undefined {
  if (!can(actor, "users", "edit", { asOf, grants: next[actor.role] })) return SELF_LOCKOUT;
  if (!can({ id: "-", role: "system-admin", status: "active" }, "users", "edit", { asOf, grants: next["system-admin"] })) return LAST_ADMIN;
  return undefined;
}
