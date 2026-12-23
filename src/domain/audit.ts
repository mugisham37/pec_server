// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/**
 * S56 audit log rules: hash chain, risk, module mapping and who sees what. Pure.
 * hash = sha256(prevHash + canonicalJson(event without hash)). Server: node:crypto SHA-256.
 */
import { createHash } from "node:crypto";
import {
  grantFor,
  can,
  type Module,
  type PermissionUser,
  type RoleGrants,
} from "./permissions.js";
import type { AuditEvent } from "./people.js";

export const GENESIS_HASH = "0".repeat(64);

/** JSON with sorted keys and no undefined, so the hash never depends on key order. */
export function canonicalJson(v: unknown): string {
  if (v === null || typeof v !== "object") return JSON.stringify(v) ?? "null";
  if (Array.isArray(v)) return `[${v.map(canonicalJson).join(",")}]`;
  const o = v as Record<string, unknown>;
  return `{${Object.keys(o)
    .filter((k) => o[k] !== undefined)
    .sort()
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(o[k])}`)
    .join(",")}}`;
}

const sha256 = (s: string) => createHash("sha256").update(s).digest("hex");

export function auditHash(e: AuditEvent, prevHash: string): string {
  return sha256(prevHash + canonicalJson({ ...e, hash: undefined, prevHash }));
}

/** Last event of the chain (highest seq), whatever the array order. */
export function chainHead(
  events: readonly AuditEvent[],
): AuditEvent | undefined {
  let head: AuditEvent | undefined;
  for (const e of events)
    if (e.seq !== undefined && (!head || e.seq > head.seq!)) head = e;
  return head;
}

/** Returns the event with seq, prevHash and hash set, chained after `head`. */
export function sealAudit(
  e: AuditEvent,
  head: AuditEvent | undefined,
): AuditEvent {
  const prevHash = head?.hash ?? GENESIS_HASH;
  const sealed = {
    ...e,
    seq: (head?.seq ?? -1) + 1,
    prevHash,
    risk: e.risk ?? auditRisk(e),
    module: e.module ?? auditModule(e),
  };
  return { ...sealed, hash: auditHash(sealed, prevHash) };
}

/** Chains a list in time order (seed). Returns new objects; input order is kept. */
export function chainAll(events: readonly AuditEvent[]): AuditEvent[] {
  const order = [...events].sort(
    (a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id),
  );
  const sealed = new Map<string, AuditEvent>();
  let head: AuditEvent | undefined;
  for (const e of order) sealed.set(e.id, (head = sealAudit(e, head)));
  return events.map((e) => sealed.get(e.id)!);
}

export type ChainResult =
  | { ok: true; count: number }
  | { ok: false; brokenAt: number; eventId: string };
/** Walks the chain by seq. Unchained (legacy) events are ignored. */
export function verifyChain(events: readonly AuditEvent[]): ChainResult {
  const chain = events
    .filter((e) => e.seq !== undefined)
    .sort((a, b) => a.seq! - b.seq!);
  let prev = GENESIS_HASH;
  for (const [i, e] of chain.entries()) {
    if (e.seq !== i || e.prevHash !== prev || e.hash !== auditHash(e, prev))
      return { ok: false, brokenAt: e.seq!, eventId: e.id };
    prev = e.hash;
  }
  return { ok: true, count: chain.length };
}

const MODULE_OF_ENTITY: Record<string, Module> = {
  requisition: "requisitions",
  approval: "approvals",
  bill: "invoices",
  invoice: "invoices",
  transaction: "transactions",
  transfer: "transactions",
  account: "accounts",
  budget: "budgets",
  reconciliation: "reconciliation",
  "month-close": "reconciliation",
  "tax-return": "taxes",
  commission: "real-estate",
  "commission-adjustment": "real-estate",
  payroll: "taxes",
  contract: "contracts",
  document: "documents",
  user: "users",
  role: "users",
  company: "settings.company",
  department: "settings.company",
  "tax-rates": "settings.taxes",
  payout: "real-estate",
  "rent-payment": "real-estate",
  lease: "real-estate",
  tenant: "real-estate",
  property: "real-estate",
  "purchase-order": "ecommerce",
  refund: "ecommerce",
  order: "ecommerce",
  product: "ecommerce",
  "stock-write-off": "ecommerce",
  "price-change": "ecommerce",
  event: "events",
  ticket: "events",
  import: "settings",
  session: "users",
};
export function auditModule(e: Pick<AuditEvent, "entity" | "module">): Module {
  return (
    (e.module as Module | undefined) ??
    MODULE_OF_ENTITY[e.entity.type] ??
    "settings"
  );
}

export const MONEY_MODULES: readonly Module[] = [
  "transactions",
  "invoices",
  "accounts",
  "budgets",
  "reconciliation",
  "reports",
  "requisitions",
  "approvals",
  "taxes",
  "settings.taxes",
];
const HIGH_ACTIONS = new Set(["permission-change", "delete"]);
const MEDIUM_ACTIONS = new Set([
  "approve",
  "reject",
  "transfer",
  "post",
  "pay",
  "file",
  "export",
]);

/** High: permission change, delete, failed sign-in, bank/payroll exports; medium: money decisions; low: the rest. */
export function auditRisk(
  e: Pick<AuditEvent, "action" | "entity" | "module">,
): "high" | "medium" | "low" {
  if (HIGH_ACTIONS.has(e.action) || e.action === "sign-in-failed")
    return "high";
  if (
    e.action === "export" &&
    (e.entity.type === "payroll" || e.entity.type === "account")
  )
    return "high";
  if (e.action === "update" && e.entity.type === "account") return "high";
  if (MEDIUM_ACTIONS.has(e.action)) return "medium";
  return "low";
}

export type AuditScope = "all" | "money" | "own" | "none";
/** §3: CEO, admin and auditor see everything; Finance manager money modules; everyone else "My activity". */
export function auditScope(user: PermissionUser, asOf: string, grants?: RoleGrants): AuditScope {
  if (!can(user, "audit-log", "view", { asOf, grants })) return "none";
  if (grantFor(user, "audit-log", grants).scope === "own") return "own";
  return user.role === "finance-manager" ? "money" : "all";
}
export function visibleAuditEvents<E extends AuditEvent>(
  events: readonly E[],
  user: PermissionUser,
  asOf: string,
  grants?: RoleGrants,
): E[] {
  const scope = auditScope(user, asOf, grants);
  if (scope === "all") return [...events];
  if (scope === "money")
    return events.filter(
      (e) => MONEY_MODULES.includes(auditModule(e)) || e.actorId === user.id,
    );
  if (scope === "own") return events.filter((e) => e.actorId === user.id);
  return [];
}
