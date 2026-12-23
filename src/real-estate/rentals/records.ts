/** Read, write and address the rental registers. */
import { aliasedTable, and, desc, eq, getTableColumns, getTableName, lt, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { REGISTER_TABLES, rentalRecords } from '../../database/schema/rentals.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { decodeCursor, pageQuerySchema, toPage } from '../../shared/pagination.js';
import { CompanyContext } from '../../shared/tenancy.js';

export type Rec = typeof rentalRecords.$inferSelect;
type Values = Partial<Omit<typeof rentalRecords.$inferInsert, 'kind' | 'companyId'>>;

/** Every register is queried under one alias, so `R.status` and friends work on whichever table holds the kind. */
export const R = aliasedTable(rentalRecords, 'r');

const own = (kind: string) => (Object.hasOwn(REGISTER_TABLES, kind) ? REGISTER_TABLES[kind as keyof typeof REGISTER_TABLES] : undefined);
const tableOf = (kind: string) => (own(kind) ?? rentalRecords) as unknown as typeof rentalRecords;
/** The table name, for raw SQL. */
export const tableName = (kind: string) => `real_estate.${getTableName(tableOf(kind))}`;
const only = (kind: string, t: typeof rentalRecords) => (own(kind) ? undefined : eq(t.kind, kind));

/** The shared columns (generated ones stay in the database); `kind` is a constant on the split tables. */
export const columns = (kind: string, t: typeof rentalRecords): ReturnType<typeof getTableColumns<typeof rentalRecords>> => {
  const picked = Object.fromEntries(Object.keys(getTableColumns(rentalRecords)).map((k) => [k, t[k as keyof typeof t]])) as Record<string, unknown>;
  if (own(kind)) picked.kind = sql<string>`${sql.raw(`'${kind}'`)}`.as('kind');
  return picked as never;
};

/** Money in a register body: whole RWF, kept as a digit string so it survives jsonb. */
export const rwf = z.coerce.bigint().nonnegative().transform(String);
export const big = (v: unknown) => BigInt((v as string | undefined) ?? 0);

export const listQuery = pageQuerySchema.extend({ status: z.string().max(30).optional(), propertyId: z.uuid().optional(), unitId: z.uuid().optional(), leaseId: z.uuid().optional(), parentId: z.uuid().optional(), partyId: z.uuid().optional() });

/** For writes nobody on staff started (public site, account, jobs, provider success). Audit keeps who it was. */
export const systemActor = (): SessionUser => {
  const { companyId, userId } = CompanyContext.require();
  return { userId: userId ?? companyId, companyId, role: 'ceo', departmentId: null, permissions: {}, approvalLimit: null, accessEndsAt: null, mfa: true } as SessionUser;
};

export async function add(tx: Tx, kind: string, prefix: string, values: Values & { status: string }): Promise<Rec> {
  const { companyId, userId } = CompanyContext.require();
  const id = uuidv7();
  const t = tableOf(kind);
  const [row] = await tx
    .insert(t)
    // The tail of a uuidv7 is random: unguessable enough to hand to an applicant.
    .values({ ref: `${prefix}-${id.slice(-8).toUpperCase()}`, createdBy: userId, ...values, id, kind, companyId })
    .onConflictDoNothing()
    .returning(columns(kind, t));
  if (!row) throw new AppError('conflict', 'That already exists.');
  return row as Rec;
}

/** By id or ref; `lock` for anything that will change it. */
export async function must(tx: Tx, kind: string, key: string, lock = false): Promise<Rec> {
  const t = aliasedTable(tableOf(kind), 'r');
  const q = tx.select(columns(kind, t)).from(t).where(and(only(kind, t), z.uuid().safeParse(key).success ? eq(t.id, key) : eq(t.ref, key)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new AppError('not-found', 'Record not found.');
  return row as Rec;
}

/** `where` uses the columns of `R`. */
export const find = (tx: Tx, kind: string, ...where: (SQL | undefined)[]) => {
  const t = aliasedTable(tableOf(kind), 'r');
  return tx.select(columns(kind, t)).from(t).where(and(only(kind, t), ...where)).orderBy(desc(t.id));
};

/** `data` is merged, the rest replaced. */
export async function patch(tx: Tx, rec: Rec, values: Values): Promise<Rec> {
  const t = tableOf(rec.kind);
  const [row] = await tx
    .update(t)
    .set({ ...values, data: { ...rec.data, ...values.data }, version: rec.version + 1 })
    .where(and(eq(t.id, rec.id), eq(t.version, rec.version)))
    .returning(columns(rec.kind, t));
  if (!row) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
  return row as Rec;
}

export const view = ({ companyId: _, key: _k, data, ...row }: Rec) => ({ ...data, ...row });

export async function page(tx: Tx, kind: string, q: z.output<typeof listQuery>, ...extra: (SQL | undefined)[]) {
  const after = q.cursor ? decodeCursor(q.cursor, z.uuid()) : undefined;
  const rows = await find(tx, kind, q.status ? eq(R.status, q.status) : undefined, q.propertyId ? eq(R.propertyId, q.propertyId) : undefined, q.unitId ? eq(R.unitId, q.unitId) : undefined, q.leaseId ? eq(R.leaseId, q.leaseId) : undefined, q.parentId ? eq(R.parentId, q.parentId) : undefined, q.partyId ? eq(R.partyId, q.partyId) : undefined, after ? lt(R.id, after) : undefined, ...extra).limit(q.limit + 1);
  const p = toPage(rows as Rec[], q.limit, (r) => r.id);
  return { ...p, items: p.items.map(view) };
}
