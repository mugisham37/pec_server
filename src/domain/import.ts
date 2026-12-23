// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/**
 * S60 import: ImportJob record and the pure cell normalisers. Every normaliser returns
 * { value } on success, plus `warning` when it auto-fixed the text, or { error }.
 */
import { z } from "zod";
import { EntityLink, Id, IsoDateTime } from "./common.js";
import { can, type Module, type PermissionUser, type RoleGrants } from "./permissions.js";

export const ImportType = z.enum([
  "tenants",
  "properties",
  "products",
  "customers",
  "suppliers",
  "opening-balances",
  "transactions",
]);
export type ImportType = z.infer<typeof ImportType>;

export const ImportJob = z.object({
  id: Id,
  type: ImportType,
  fileName: z.string(),
  rowCount: z.number().int().nonnegative(),
  /** File header → PEC field. */
  mapping: z.record(z.string(), z.string()),
  results: z.object({
    created: z.number().int(),
    updated: z.number().int(),
    skipped: z.number().int(),
    errors: z.number().int(),
  }),
  created: z.array(EntityLink),
  /** Opening balances: account id → balance before the import, to reverse on undo. */
  previous: z
    .record(
      z.string(),
      z.object({ openingBalance: z.number(), openingDate: z.string() }),
    )
    .optional(),
  byId: Id,
  at: IsoDateTime,
  undoUntil: IsoDateTime,
  status: z.enum(["done", "partial", "undone"]),
  undoneAt: IsoDateTime.optional(),
  /** Records kept on undo because they were changed or have dependants. */
  kept: z.array(EntityLink).optional(),
});
export type ImportJob = z.infer<typeof ImportJob>;

export const UNDO_WINDOW_MS = 24 * 3_600_000;

export type Cell<T> =
  | { value: T; warning?: string; error?: undefined }
  | { value?: undefined; error: string; warning?: undefined };
const ok = <T>(value: T, warning?: string): Cell<T> =>
  warning ? { value, warning } : { value };
const fail = <T>(error: string): Cell<T> => ({ error });

/* ------------------------------------------------------------------ phone */

/** 078…, 78…, 25078…, +250 78… → "+250 78X XXX XXX". 072/073 Airtel, 078/079 MTN; others warn. */
export function normalisePhone(raw: string): Cell<string> {
  const d = raw.replace(/[\s.\-()]/g, "").replace(/^\+/, "");
  const local = d.startsWith("250")
    ? d.slice(3)
    : d.startsWith("0")
      ? d.slice(1)
      : d;
  if (!/^\d+$/.test(local)) return fail("Phone has letters or symbols");
  if (local.length !== 9 || !local.startsWith("7"))
    return fail(
      local.length < 9
        ? "Phone is too short"
        : local.length > 9
          ? "Phone is too long"
          : "Rwandan mobile numbers start with 07",
    );
  const value = `+250 ${local.slice(0, 3)} ${local.slice(3, 6)} ${local.slice(6)}`;
  if (!/^7[2389]/.test(local)) return ok(value, "Not an MTN or Airtel number");
  return ok(value, value !== raw.trim() ? "Reformatted" : undefined);
}

/* ------------------------------------------------------------------ national ID */

/** 16 digits; 1 citizen / 2 refugee / 3 foreigner; birth year 1900…(year−16); sex digit 7 or 8. */
export function checkNationalId(raw: string, currentYear: number): Cell<string> {
  const d = raw.replace(/\s/g, "");
  const err = "National ID must be 16 digits";
  if (!/^\d{16}$/.test(d)) return fail(err);
  const year = Number(d.slice(1, 5));
  if (
    !"123".includes(d[0]) ||
    year < 1900 ||
    year > currentYear - 16 ||
    !"78".includes(d[5])
  )
    return fail(
      `${err} and start 1 YYYY 7/8 (check the birth year and sex digit)`,
    );
  return ok(d, d !== raw.trim() ? "Removed spaces" : undefined);
}

/* ------------------------------------------------------------------ dates */

const MONTHS: Record<string, number> = {
  jan: 1,
  janv: 1,
  feb: 2,
  fev: 2,
  fevr: 2,
  mar: 3,
  mars: 3,
  apr: 4,
  avr: 4,
  may: 5,
  mai: 5,
  jun: 6,
  juin: 6,
  jul: 7,
  juil: 7,
  aug: 8,
  aout: 8,
  sep: 9,
  sept: 9,
  oct: 10,
  nov: 11,
  dec: 12,
};
const iso = (y: number, m: number, d: number) =>
  `${y}-${String(m).padStart(2, "0")}-${String(d).padStart(2, "0")}`;
const exists = (y: number, m: number, d: number) =>
  m >= 1 && m <= 12 && d >= 1 && d <= new Date(Date.UTC(y, m, 0)).getUTCDate();

/** Excel serial day (1900 system, with its fake 29 Feb 1900) → ISO date. */
export function excelSerialToIso(serial: number): string {
  return new Date(Date.UTC(1899, 11, 30) + Math.floor(serial) * 86_400_000)
    .toISOString()
    .slice(0, 10);
}

/** Day-first always (03/04/2026 = 3 April). Also YYYY-MM-DD, "1 Feb 2026", "1 févr. 2026" and Excel serials. */
export function parseDate(raw: string | number): Cell<string> {
  if (typeof raw === "number" || /^\d{4,5}(\.\d+)?$/.test(String(raw).trim())) {
    const n = Number(raw);
    return n > 0 && n < 100_000 ? ok(excelSerialToIso(n)) : fail("Not a date");
  }
  const s = raw
    .trim()
    .toLowerCase()
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "");
  let y: number, m: number, d: number;
  let r: RegExpExecArray | null;
  if ((r = /^(\d{4})-(\d{1,2})-(\d{1,2})$/.exec(s)))
    [y, m, d] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})[/.-](\d{1,2})[/.-](\d{4})$/.exec(s)))
    [d, m, y] = [Number(r[1]), Number(r[2]), Number(r[3])];
  else if ((r = /^(\d{1,2})\s+([a-z]+)\.?\s+(\d{4})$/.exec(s)) && MONTHS[r[2]])
    [d, m, y] = [Number(r[1]), MONTHS[r[2]], Number(r[3])];
  else return fail("Use a date like 31/12/2026");
  return exists(y, m, d) ? ok(iso(y, m, d)) : fail("Date doesn't exist");
}

/* ------------------------------------------------------------------ RWF amounts */

/** "1.150.000 Frw" → 1150000 (auto-fixed warning); "(250,000)" → −250000; "12,50" → 13 rounded. */
export function parseAmount(raw: string | number): Cell<number> {
  if (typeof raw === "number")
    return Number.isInteger(raw)
      ? ok(raw)
      : ok(Math.round(raw), "Rounded to whole francs");
  let s = raw.replace(/\u00a0/g, " ").trim();
  const original = s;
  s = s.replace(/\b(rwf|frw)\b/gi, "").trim();
  let neg = false;
  if (/^\(.*\)$/.test(s)) [neg, s] = [true, s.slice(1, -1).trim()];
  if (s.startsWith("-")) [neg, s] = [true, s.slice(1).trim()];
  let warning: string | undefined;
  let whole: string;
  if (/^\d{1,3}([., ]\d{3})+$/.test(s)) whole = s.replace(/[., ]/g, "");
  else if (/^\d+$/.test(s)) whole = s;
  else {
    const r = /^(\d{1,3}(?:[. ,]\d{3})*|\d+)[.,](\d{1,2})$/.exec(s);
    if (!r) return fail("Not an amount");
    whole = String(Math.round(Number(`${r[1].replace(/[., ]/g, "")}.${r[2]}`)));
    warning = "Rounded to whole francs";
  }
  const value = (neg ? -1 : 1) * Number(whole);
  if (!warning && original !== String(value))
    warning = `Read “${original}” as ${value}`;
  return ok(value, warning);
}

/* ------------------------------------------------------------------ names */

export function normaliseName(raw: string): Cell<string> {
  const s = raw.trim().replace(/\s+/g, " ");
  if (!s) return fail("Name is required");
  if (s === s.toUpperCase() && /[A-Z]/.test(s))
    return ok(
      s.toLowerCase().replace(/(^|[\s'-])\p{L}/gu, (c) => c.toUpperCase()),
      "Changed case",
    );
  return ok(s);
}

/* ------------------------------------------------------------------ duplicates */

export type DuplicateHit =
  | { row: number; kind: "file"; firstRow: number }
  | { row: number; kind: "store"; existingId: string; label: string };
/**
 * Rows whose key repeats an earlier row ("Duplicate of row 12") or an existing record ("Already in PEC").
 * Rows are 1-based as the user sees them (header excluded). Empty keys are never duplicates.
 */
export function findDuplicates<R>(
  rows: readonly R[],
  key: (r: R) => string,
  existing: readonly { key: string; id: string; label: string }[] = [],
): DuplicateHit[] {
  const store = new Map(existing.filter((e) => e.key).map((e) => [e.key, e]));
  const seen = new Map<string, number>();
  const hits: DuplicateHit[] = [];
  rows.forEach((r, i) => {
    const k = key(r);
    if (!k) return;
    const row = i + 1;
    const first = seen.get(k);
    const inStore = store.get(k);
    if (first) hits.push({ row, kind: "file", firstRow: first });
    else if (inStore)
      hits.push({
        row,
        kind: "store",
        existingId: inStore.id,
        label: inStore.label,
      });
    if (!first) seen.set(k, row);
  });
  return hits;
}

/** tenant/customer key: national ID, else phone + lower(name). */
export const personKey = (p: {
  nationalId?: string;
  phone?: string;
  name: string;
}) =>
  p.nationalId
    ? `id:${p.nationalId}`
    : `p:${(p.phone ?? "").replace(/\D/g, "").slice(-9)}|${p.name.trim().toLowerCase()}`;

/* ------------------------------------------------------------------ who may import (§3) */


export const IMPORT_MODULE: Record<ImportType, Module> = {
  tenants: "real-estate", properties: "real-estate", products: "ecommerce", customers: "ecommerce", suppliers: "ecommerce",
  "opening-balances": "accounts", transactions: "reconciliation",
};
/** Admin and Finance for every type (opening balances: admin/CEO/finance only); department managers for their own types. shortcut: uses "create", no "import" action yet. */
export function canImport(user: PermissionUser, type: ImportType, asOf: string, grants?: RoleGrants): boolean {
  if (user.status !== "active") return false;
  if (user.role === "system-admin" || user.role === "finance-manager" || user.role === "ceo") return true;
  if (type === "opening-balances" || type === "transactions") return false;
  return user.role === "department-manager" && can(user, IMPORT_MODULE[type], "create", { asOf, grants });
}
