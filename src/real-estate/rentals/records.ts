/** Read, write and address the rental registers. */
import { and, desc, eq, lt, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { rentalRecords } from '../../database/schema/rentals.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { decodeCursor, pageQuerySchema, toPage } from '../../shared/pagination.js';
import { CompanyContext } from '../../shared/tenancy.js';

export type Rec = typeof rentalRecords.$inferSelect;
type Values = Partial<Omit<typeof rentalRecords.$inferInsert, 'kind' | 'companyId'>>;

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
  const [row] = await tx
    .insert(rentalRecords)
    // The tail of a uuidv7 is random: unguessable enough to hand to an applicant.
    .values({ ref: `${prefix}-${id.slice(-8).toUpperCase()}`, createdBy: userId, ...values, id, kind, companyId })
    .onConflictDoNothing()
    .returning();
  if (!row) throw new AppError('conflict', 'That already exists.');
  return row;
}

/** By id or ref; `lock` for anything that will change it. */
export async function must(tx: Tx, kind: string, key: string, lock = false): Promise<Rec> {
  const q = tx.select().from(rentalRecords).where(and(eq(rentalRecords.kind, kind), z.uuid().safeParse(key).success ? eq(rentalRecords.id, key) : eq(rentalRecords.ref, key)));
  const [row] = lock ? await q.for('update') : await q;
  if (!row) throw new AppError('not-found', 'Record not found.');
  return row;
}

export const find = (tx: Tx, kind: string, ...where: (SQL | undefined)[]) =>
  tx.select().from(rentalRecords).where(and(eq(rentalRecords.kind, kind), ...where)).orderBy(desc(rentalRecords.id));

/** `data` is merged, the rest replaced. */
export async function patch(tx: Tx, rec: Rec, values: Values): Promise<Rec> {
  const [row] = await tx
    .update(rentalRecords)
    .set({ ...values, data: { ...rec.data, ...values.data }, version: rec.version + 1 })
    .where(and(eq(rentalRecords.id, rec.id), eq(rentalRecords.version, rec.version)))
    .returning();
  if (!row) throw new AppError('conflict', 'Someone else changed this. Reload and try again.');
  return row;
}

export const view = ({ companyId: _, key: _k, data, ...row }: Rec) => ({ ...data, ...row });

export async function page(tx: Tx, kind: string, q: z.output<typeof listQuery>, ...extra: (SQL | undefined)[]) {
  const t = rentalRecords;
  const after = q.cursor ? decodeCursor(q.cursor, z.uuid()) : undefined;
  const rows = await find(tx, kind, q.status ? eq(t.status, q.status) : undefined, q.propertyId ? eq(t.propertyId, q.propertyId) : undefined, q.unitId ? eq(t.unitId, q.unitId) : undefined, q.leaseId ? eq(t.leaseId, q.leaseId) : undefined, q.parentId ? eq(t.parentId, q.parentId) : undefined, q.partyId ? eq(t.partyId, q.partyId) : undefined, after ? lt(t.id, after) : undefined, ...extra).limit(q.limit + 1);
  const p = toPage(rows, q.limit, (r) => r.id);
  return { ...p, items: p.items.map(view) };
}
