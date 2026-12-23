// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/**
 * S60 per-type import rules: PEC fields with header aliases, auto-matching, and the row checker.
 * Pure: the caller passes an ImportContext built from the store (data/selectors/import.ts).
 * The same checker runs in the browser (Check rows) and again inside the import API.
 */
import {
  checkNationalId,
  findDuplicates,
  normaliseName,
  normalisePhone,
  parseAmount,
  parseDate,
  personKey,
  type Cell,
  type ImportType,
} from "./import.js";

export type FieldKind =
  | "text"
  | "name"
  | "phone"
  | "nid"
  | "tin"
  | "date"
  | "amount"
  | "int"
  | "email"
  | "choice";
export type ImportField = {
  key: string;
  label: string;
  kind: FieldKind;
  required?: boolean;
  /** Normalised header spellings that match this field. */
  aliases: string[];
  choices?: readonly string[];
  numeric?: boolean;
};
export type ImportTypeDef = {
  type: ImportType;
  label: string;
  /** "tenant" / "tenants" for counts. */
  one: string;
  many: string;
  description: string;
  fields: ImportField[];
  duplicateHint: string;
};

const f = (
  key: string,
  label: string,
  kind: FieldKind,
  aliases: string[],
  extra: Partial<ImportField> = {},
): ImportField => ({
  key,
  label,
  kind,
  aliases: [key.toLowerCase(), label.toLowerCase(), ...aliases],
  numeric: kind === "amount" || kind === "int",
  ...extra,
});
const NAME = [
  "name",
  "names",
  "full names",
  "fullname",
  "amazina",
  "nom",
  "nom complet",
];
const PHONE = [
  "tel",
  "telephone",
  "phone number",
  "telefone",
  "mobile",
  "msisdn",
  "momo",
  "numero",
];
const NID = [
  "id",
  "nid",
  "id number",
  "national id number",
  "indangamuntu",
  "id no",
];
const TIN = ["tin number", "tax id", "nif"];
const EMAIL = ["e-mail", "email address", "mail"];

export const PROPERTY_TYPES = [
  "apartments",
  "houses",
  "offices",
  "commercial",
] as const;
export const DISTRICTS = ["Gasabo", "Kicukiro", "Nyarugenge"] as const;
export const UNIT_TYPES = [
  "studio",
  "1-bed",
  "2-bed",
  "3-bed",
  "house",
  "office",
  "shop",
] as const;
export const PRODUCT_CATEGORIES = [
  "electronics",
  "home-kitchen",
  "beauty",
  "fashion",
  "groceries",
] as const;

export const IMPORT_TYPES: Record<ImportType, ImportTypeDef> = {
  tenants: {
    type: "tenants",
    label: "Tenants",
    one: "tenant",
    many: "tenants",
    description:
      "Names, phones, IDs and, if they rent already, their unit and lease",
    duplicateHint: "matched by national ID, or phone + name",
    fields: [
      f("name", "Full name", "name", NAME, { required: true }),
      f("phone", "Phone", "phone", PHONE, { required: true }),
      f("nationalId", "National ID", "nid", NID, { required: true }),
      f("email", "Email", "email", EMAIL),
      f("property", "Property", "text", ["building", "inyubako", "immeuble"]),
      f("unit", "Unit", "text", [
        "unit code",
        "door",
        "apartment",
        "appartement",
        "room",
      ]),
      f("rent", "Rent (RWF)", "amount", [
        "rent",
        "monthly rent",
        "amount",
        "ubukode",
        "loyer",
      ]),
      f("leaseStart", "Lease start", "date", [
        "start",
        "start date",
        "move in",
        "from",
      ]),
      f("leaseEnd", "Lease end", "date", ["end", "end date", "to", "until"]),
      f("deposit", "Deposit", "amount", [
        "deposit (rwf)",
        "caution",
        "ingwate",
      ]),
    ],
  },
  properties: {
    type: "properties",
    label: "Properties & units",
    one: "unit",
    many: "units",
    description: "Buildings and their units, one unit per row",
    duplicateHint: "matched by property + unit code",
    fields: [
      f("property", "Property", "text", ["property name", "building", "name"], {
        required: true,
      }),
      f("landlord", "Landlord", "text", ["owner", "nyirinzu"], {
        required: true,
      }),
      f("propertyType", "Property type", "choice", ["type", "category"], {
        required: true,
        choices: PROPERTY_TYPES,
      }),
      f("district", "District", "choice", ["akarere"], {
        required: true,
        choices: DISTRICTS,
      }),
      f("sector", "Sector", "text", ["umurenge"]),
      f("unit", "Unit code", "text", ["unit", "door", "code"], {
        required: true,
      }),
      f("unitType", "Unit type", "choice", ["bedrooms", "layout"], {
        choices: UNIT_TYPES,
      }),
      f("size", "Size m²", "int", ["size", "sqm", "m2", "area"]),
      f("rent", "Asking rent", "amount", ["rent", "rent (rwf)", "price"], {
        required: true,
      }),
    ],
  },
  products: {
    type: "products",
    label: "Products",
    one: "product",
    many: "products",
    description: "SKU, name, price, cost and opening stock",
    duplicateHint: "matched by SKU",
    fields: [
      f("sku", "SKU", "text", ["code", "item code", "reference", "ref"], {
        required: true,
      }),
      f(
        "name",
        "Name",
        "text",
        ["product", "product name", "item", "description"],
        { required: true },
      ),
      f("category", "Category", "choice", ["group", "department"], {
        required: true,
        choices: PRODUCT_CATEGORIES,
      }),
      f("supplier", "Supplier", "text", ["vendor"], { required: true }),
      f(
        "price",
        "Unit price",
        "amount",
        ["price", "selling price", "price (rwf)"],
        { required: true },
      ),
      f("cost", "Cost", "amount", ["unit cost", "buying price", "cost (rwf)"], {
        required: true,
      }),
      f("stock", "Opening stock", "int", [
        "qty",
        "quantity",
        "stock",
        "on hand",
      ]),
      f("reorder", "Reorder level", "int", [
        "reorder",
        "reorder point",
        "min stock",
      ]),
    ],
  },
  customers: {
    type: "customers",
    label: "Customers",
    one: "customer",
    many: "customers",
    description: "Names and how to reach them",
    duplicateHint: "matched by TIN, or phone + name",
    fields: [
      f("name", "Name", "name", NAME, { required: true }),
      f("phone", "Phone", "phone", PHONE),
      f("email", "Email", "email", EMAIL),
      f("tin", "TIN", "tin", TIN),
      f("address", "Area", "text", ["address", "location", "district"]),
    ],
  },
  suppliers: {
    type: "suppliers",
    label: "Suppliers",
    one: "supplier",
    many: "suppliers",
    description: "Who you buy from, with TIN and payment terms",
    duplicateHint: "matched by TIN, or name",
    fields: [
      f("name", "Name", "text", NAME, { required: true }),
      f("tin", "TIN", "tin", TIN, { required: true }),
      f("phone", "Phone", "phone", PHONE),
      f("email", "Email", "email", EMAIL),
      f("terms", "Payment terms (days)", "int", [
        "terms",
        "payment terms",
        "days",
      ]),
    ],
  },
  "opening-balances": {
    type: "opening-balances",
    label: "Opening balances",
    one: "balance",
    many: "balances",
    description:
      "What each bank, MoMo and cash account held on your books start date",
    duplicateHint: "matched by account",
    fields: [
      f("account", "Account", "text", ["account name", "bank", "konti"], {
        required: true,
      }),
      f(
        "balance",
        "Balance",
        "amount",
        ["amount", "opening balance", "balance (rwf)"],
        { required: true },
      ),
      f("asOf", "As of", "date", ["date", "as at", "as of date"], {
        required: true,
      }),
    ],
  },
  transactions: {
    type: "transactions",
    label: "Bank & MoMo lines",
    one: "line",
    many: "lines",
    description: "Statement lines; they land in the reconciliation inbox",
    duplicateHint: "matched by date, amount and description",
    fields: [
      f("date", "Date", "date", ["value date", "transaction date", "itariki"], {
        required: true,
      }),
      f(
        "description",
        "Description",
        "text",
        ["details", "narration", "particulars", "libelle"],
        { required: true },
      ),
      f("amount", "Amount", "amount", ["amount (rwf)", "value", "montant"], {
        required: true,
      }),
      f("account", "Account", "text", ["account name", "bank"], {
        required: true,
      }),
      f("reference", "Reference", "text", ["ref", "transaction id", "txn id"]),
    ],
  },
};

/* ------------------------------------------------------------------ matching */

export const normHeader = (h: string) =>
  h
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/[_*.:]+/g, " ")
    .replace(/\s+/g, " ")
    .trim();

/** Header → field key with a confidence (1 exact alias, 0.7 partial). Each field is used once. */
export function autoMatch(
  headers: string[],
  fields: ImportField[],
): Record<string, { field?: string; confidence?: number }> {
  const out: Record<string, { field?: string; confidence?: number }> = {};
  const used = new Set<string>();
  for (const h of headers) {
    const n = normHeader(h);
    const hit = fields.find(
      (fd) => !used.has(fd.key) && fd.aliases.includes(n),
    );
    if (hit) {
      used.add(hit.key);
      out[h] = { field: hit.key, confidence: 1 };
    }
  }
  for (const h of headers) {
    if (out[h]) continue;
    const n = normHeader(h);
    const hit =
      n.length > 2
        ? fields.find(
            (fd) =>
              !used.has(fd.key) &&
              fd.aliases.some(
                (a) => a.length > 2 && (n.includes(a) || a.includes(n)),
              ),
          )
        : undefined;
    if (hit) {
      used.add(hit.key);
      out[h] = { field: hit.key, confidence: 0.7 };
    } else out[h] = {};
  }
  return out;
}

/* ------------------------------------------------------------------ context + check */

export type ImportContext = {
  today: string;
  booksStart?: string;
  lockedMonths: string[];
  properties: { id: string; name: string; district: string }[];
  units: {
    id: string;
    propertyId: string;
    label: string;
    occupiedBy?: string;
  }[];
  landlords: { id: string; name: string }[];
  suppliers: { id: string; name: string; tin: string }[];
  accounts: { id: string; name: string; numberMasked: string }[];
  /** Existing records for "Already in PEC". */
  people: { key: string; id: string; label: string }[];
  skus: { key: string; id: string; label: string }[];
  statementKeys: { key: string; id: string; label: string }[];
};

export type IssueKind = "error" | "warning";
export type RowIssue = {
  kind: IssueKind;
  message: string;
  code: string;
  suggestion?: string;
  fix?: string;
};
export type RowStatus = "ready" | "warning" | "error" | "duplicate";
export type CheckedRow = {
  row: number;
  raw: Record<string, string>;
  clean: Record<string, string | number | undefined>;
  issues: Record<string, RowIssue>;
  status: RowStatus;
  message?: string;
  duplicateOf?: { row?: number; id?: string; label?: string };
};

const fold = (s: string) =>
  s
    .normalize("NFD")
    .replace(/[\u0300-\u036f]/g, "")
    .toLowerCase()
    .replace(/\s+/g, " ")
    .trim();
export function levenshtein(a: string, b: string): number {
  const d = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let prev = d[0]!;
    d[0] = i;
    for (let j = 1; j <= b.length; j++) {
      const tmp = d[j]!;
      d[j] = Math.min(
        d[j]! + 1,
        d[j - 1]! + 1,
        prev + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
      prev = tmp;
    }
  }
  return d[b.length]!;
}
const nearest = (v: string, options: string[]) => {
  let best: string | undefined;
  let score = 3;
  for (const o of options) {
    const s = levenshtein(fold(v), fold(o));
    if (s < score) [best, score] = [o, s];
  }
  return best;
};

/** Normalisations that only change formatting are silent (not warnings). */
const SILENT = new Set(["Reformatted", "Removed spaces"]);

function cell(
  field: ImportField,
  raw: string,
  currentYear: number,
): Cell<string | number> | undefined {
  const v = raw.trim();
  if (!v) return undefined;
  switch (field.kind) {
    case "name":
      return normaliseName(v);
    case "phone":
      return normalisePhone(v);
    case "nid":
      return checkNationalId(v, currentYear);
    case "tin": {
      const d = v.replace(/\s/g, "");
      return /^\d{9}$/.test(d)
        ? { value: d }
        : { error: "TIN must be 9 digits" };
    }
    case "date":
      return parseDate(v);
    case "email":
      return /^\S+@\S+\.\S+$/.test(v)
        ? { value: v.toLowerCase() }
        : { error: "Email doesn't look right" };
    case "int":
      return /^\d+$/.test(v.replace(/[\s,]/g, ""))
        ? { value: Number(v.replace(/[\s,]/g, "")) }
        : { error: "Use a whole number" };
    case "amount": {
      const r = parseAmount(v);
      // Thousands separators alone are fine; text like "Frw" is a warning that "Fix all" confirms.
      if (
        r.warning &&
        /^\(?-?[\d.,\s]+\)?$/.test(v) &&
        !r.warning.startsWith("Rounded")
      )
        return { value: r.value! };
      if (r.warning?.startsWith("Read"))
        return {
          value: r.value!,
          warning: `${field.label.replace(/ \(RWF\)/, "")} is text: '${v}'`,
        };
      return r;
    }
    case "choice": {
      const hit = field.choices!.find((c) => fold(c) === fold(v));
      return hit
        ? { value: hit }
        : { error: `Use one of: ${field.choices!.join(", ")}` };
    }
    default:
      return { value: v.replace(/\s+/g, " ") };
  }
}

const worst = (issues: Record<string, RowIssue>): IssueKind | undefined =>
  Object.values(issues).some((i) => i.kind === "error")
    ? "error"
    : Object.values(issues).length
      ? "warning"
      : undefined;

/** Validates every row; rows are 1-based as the user sees them. */
export function checkRows(
  type: ImportType,
  rows: Record<string, string>[],
  ctx: ImportContext,
): CheckedRow[] {
  const def = IMPORT_TYPES[type];
  const checked = rows.map((raw, i): CheckedRow => {
    const clean: CheckedRow["clean"] = {};
    const issues: Record<string, RowIssue> = {};
    const err = (
      key: string,
      message: string,
      code: string,
      extra: Partial<RowIssue> = {},
    ) => (issues[key] = { kind: "error", message, code, ...extra });
    for (const fd of def.fields) {
      const r = cell(fd, raw[fd.key] ?? "", Number(ctx.today.slice(0, 4)));
      if (!r) {
        if (fd.required)
          err(
            fd.key,
            `${fd.label.replace(/ \(RWF\)/, "")} required`,
            `missing-${fd.key}`,
          );
        continue;
      }
      if (r.error) {
        err(fd.key, r.error, `bad-${fd.key}`);
        continue;
      }
      clean[fd.key] = r.value;
      if (r.warning && !SILENT.has(r.warning))
        issues[fd.key] = {
          kind: "warning",
          message: r.warning,
          code: `${fd.kind}-${r.warning.startsWith(fd.label.replace(/ \(RWF\)/, "")) ? "text" : r.warning}`,
          fix: String(r.value),
        };
    }
    rules(type, clean, issues, err, ctx);
    const w = worst(issues);
    const first = Object.values(issues).find((x) => x.kind === w);
    return {
      row: i + 1,
      raw,
      clean,
      issues,
      status: w ?? "ready",
      message: first?.message,
    };
  });
  // Duplicates: only for rows that are otherwise importable.
  const key = dupKey(type);
  const existing =
    type === "products"
      ? ctx.skus
      : type === "transactions"
        ? ctx.statementKeys
        : type === "tenants" || type === "customers"
          ? ctx.people
          : [];
  for (const hit of findDuplicates(
    checked,
    (c) => (c.status === "error" ? "" : key(c.clean)),
    existing,
  )) {
    const c = checked[hit.row - 1]!;
    c.status = "duplicate";
    c.message =
      hit.kind === "file"
        ? `Duplicate of row ${hit.firstRow}`
        : `Already in PEC: ${hit.label}`;
    c.duplicateOf =
      hit.kind === "file"
        ? { row: hit.firstRow }
        : { id: hit.existingId, label: hit.label };
  }
  return checked;
}

export function dupKey(type: ImportType): (c: CheckedRow["clean"]) => string {
  const s = (v: unknown) => (v === undefined ? "" : String(v));
  switch (type) {
    case "tenants":
    case "customers":
      return (c) =>
        c.name
          ? personKey({
              nationalId: s(c.nationalId ?? c.tin) || undefined,
              phone: s(c.phone),
              name: s(c.name),
            })
          : "";
    case "products":
      return (c) => s(c.sku).toUpperCase();
    case "suppliers":
      return (c) => (c.tin ? `tin:${s(c.tin)}` : fold(s(c.name)));
    case "properties":
      return (c) => `${fold(s(c.property))}|${fold(s(c.unit))}`;
    case "opening-balances":
      return (c) => s(c.accountId);
    case "transactions":
      return (c) =>
        `${s(c.date)}|${s(c.amount)}|${s(c.description).toLowerCase()}|${s(c.accountId)}`;
  }
}

type Err = (
  key: string,
  message: string,
  code: string,
  extra?: Partial<RowIssue>,
) => void;
function rules(
  type: ImportType,
  c: CheckedRow["clean"],
  issues: Record<string, RowIssue>,
  err: Err,
  ctx: ImportContext,
) {
  const s = (k: string) => (c[k] === undefined ? "" : String(c[k]));
  const findAccount = (key: string) => {
    if (!c[key]) return;
    const v = fold(s(key));
    const a = ctx.accounts.find(
      (x) =>
        fold(x.name) === v || fold(x.numberMasked) === v || x.id === s(key),
    );
    if (a) c.accountId = a.id;
    else
      err(key, "Account not found", "account-missing", {
        suggestion: nearest(
          s(key),
          ctx.accounts.map((x) => x.name),
        ),
      });
  };
  switch (type) {
    case "tenants": {
      const leaseKeys = ["property", "unit", "rent", "leaseStart"] as const;
      const given = leaseKeys.filter((k) => c[k] !== undefined || issues[k]);
      if (given.length)
        for (const k of leaseKeys)
          if (c[k] === undefined && !issues[k])
            err(
              k,
              `${k === "leaseStart" ? "Lease start" : k[0]!.toUpperCase() + k.slice(1)} required for a lease`,
              `missing-${k}`,
            );
      if (!c.property) break;
      const prop = ctx.properties.find(
        (p) => fold(p.name) === fold(s("property")),
      );
      if (!prop) {
        err("property", "Property not found", "property-missing", {
          suggestion: nearest(
            s("property"),
            ctx.properties.map((p) => p.name),
          ),
        });
        break;
      }
      c.propertyId = prop.id;
      if (!c.unit) break;
      const units = ctx.units.filter((u) => u.propertyId === prop.id);
      const unit = units.find((u) => fold(u.label) === fold(s("unit")));
      if (!unit)
        err("unit", "Unit not found", "unit-missing", {
          suggestion: nearest(
            s("unit"),
            units.map((u) => u.label),
          ),
        });
      else if (unit.occupiedBy)
        err("unit", `Unit already let to ${unit.occupiedBy}`, "unit-let");
      else c.unitId = unit.id;
      if (typeof c.rent === "number" && c.rent <= 0)
        err("rent", "Rent must be more than 0", "rent-zero");
      if (c.leaseEnd && c.leaseStart && s("leaseEnd") < s("leaseStart"))
        err("leaseEnd", "Lease ends before it starts", "lease-dates");
      break;
    }
    case "properties": {
      const ll = ctx.landlords.find(
        (l) => fold(l.name) === fold(s("landlord")),
      );
      if (c.landlord && !ll)
        err("landlord", "Landlord not found", "landlord-missing", {
          suggestion: nearest(
            s("landlord"),
            ctx.landlords.map((l) => l.name),
          ),
        });
      else if (ll) c.landlordId = ll.id;
      const prop = ctx.properties.find(
        (p) => fold(p.name) === fold(s("property")),
      );
      if (prop) {
        c.propertyId = prop.id;
        if (
          ctx.units.some(
            (u) =>
              u.propertyId === prop.id && fold(u.label) === fold(s("unit")),
          )
        )
          err(
            "unit",
            `${s("unit")} already exists in ${prop.name}`,
            "unit-exists",
          );
      }
      if (typeof c.rent === "number" && c.rent <= 0)
        err("rent", "Rent must be more than 0", "rent-zero");
      break;
    }
    case "products": {
      if (c.sku && !/^[A-Z0-9-]+$/i.test(s("sku")))
        err("sku", "SKU: letters, digits and dashes only", "bad-sku");
      else if (c.sku) c.sku = s("sku").toUpperCase();
      const sup = ctx.suppliers.find(
        (x) => fold(x.name) === fold(s("supplier")),
      );
      if (c.supplier && !sup)
        err("supplier", "Supplier not found", "supplier-missing", {
          suggestion: nearest(
            s("supplier"),
            ctx.suppliers.map((x) => x.name),
          ),
        });
      else if (sup) c.supplierId = sup.id;
      if (typeof c.price === "number" && c.price <= 0)
        err("price", "Price must be more than 0", "price-zero");
      if (typeof c.cost === "number" && c.cost <= 0)
        err("cost", "Cost must be more than 0", "cost-zero");
      else if (
        typeof c.cost === "number" &&
        typeof c.price === "number" &&
        c.cost > c.price &&
        !issues.cost
      )
        issues.cost = {
          kind: "warning",
          message: "Cost is above the price",
          code: "cost-above",
        };
      break;
    }
    case "customers":
      if (!c.phone && !c.email && !issues.phone && !issues.email)
        err("phone", "Add a phone or an email", "missing-contact");
      break;
    case "suppliers":
      if (ctx.suppliers.some((x) => x.tin === s("tin")))
        err(
          "tin",
          `Already in PEC: ${ctx.suppliers.find((x) => x.tin === s("tin"))!.name}`,
          "tin-exists",
        );
      break;
    case "opening-balances":
      findAccount("account");
      if (c.asOf && ctx.booksStart && c.asOf !== ctx.booksStart)
        err(
          "asOf",
          `Must be your books start date (${ctx.booksStart})`,
          "as-of",
        );
      if (c.asOf && ctx.lockedMonths.includes(s("asOf").slice(0, 7)))
        err("asOf", "That month is closed", "closed");
      break;
    case "transactions":
      findAccount("account");
      if (c.date && ctx.lockedMonths.includes(s("date").slice(0, 7)))
        err("date", "Date is in a closed month", "closed");
      if (c.date && s("date") > ctx.today)
        err("date", "Date is in the future", "future");
      if (c.amount === 0) err("amount", "Amount can't be 0", "amount-zero");
      break;
  }
}

/* ------------------------------------------------------------------ summary + fixes */

export function importCounts(rows: CheckedRow[]) {
  const n = (s: RowStatus) => rows.filter((r) => r.status === s).length;
  return {
    ready: n("ready"),
    warnings: n("warning"),
    errors: n("error"),
    duplicates: n("duplicate"),
  };
}
export const importable = (rows: CheckedRow[]) =>
  rows.filter((r) => r.status === "ready" || r.status === "warning");

/** "Fix all like this": rows with the same warning code get the normalised value written back. */
export function fixAll(
  rows: Record<string, string>[],
  checked: CheckedRow[],
  key: string,
  code: string,
): Record<string, string>[] {
  return rows.map((raw, i) => {
    const issue = checked[i]?.issues[key];
    return issue?.code === code && issue.fix !== undefined
      ? { ...raw, [key]: issue.fix }
      : raw;
  });
}

/** Errors CSV: the mapped columns + an "Error" column, rows that won't import only. */
export function errorRows(type: ImportType, checked: CheckedRow[]): string[][] {
  const fields = IMPORT_TYPES[type].fields;
  return [
    ["Row", ...fields.map((x) => x.label), "Error"],
    ...checked
      .filter((r) => r.status === "error" || r.status === "duplicate")
      .map((r) => [
        String(r.row),
        ...fields.map((x) => r.raw[x.key] ?? ""),
        r.message ?? "",
      ]),
  ];
}

/** Template header row per type. */
export const templateHeaders = (type: ImportType) =>
  IMPORT_TYPES[type].fields.map((x) => x.label);

export const isImportType = (s: string): s is ImportType => s in IMPORT_TYPES;
