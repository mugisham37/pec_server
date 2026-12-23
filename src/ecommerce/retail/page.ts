import { sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { like } from '../../real-estate/keyset.js';
import { decodeCursor, pageQuerySchema, toPage } from '../../shared/pagination.js';
import { AppError } from '../../shared/errors.js';
import type { Row } from './kit.js';

export const listQuery = pageQuerySchema.extend({ q: z.string().trim().max(80).optional(), status: z.string().max(30).optional() });
export type ListQuery = z.output<typeof listQuery>;
export type ListPage = { items: Row[]; nextCursor: string | null; total?: number; counts?: Record<string, number>; sortable?: string[] };

type Options = {
  /** Output columns that may be sorted on; they must never be null. */
  sorts: string[];
  fallback: string;
  search?: string[];
  /** The query has a `status` column to filter and count by. */
  status?: boolean;
  /** bigint columns, sent as digit strings like all money. */
  money?: string[];
};

const cursorShape = z.tuple([z.string(), z.string(), z.string()]);

/**
 * Keyset page over any select that outputs a unique `id` column. Column names reach SQL only from
 * `Options`, never from the request. Totals and status counts come with the first page only.
 */
export async function paged(tx: Tx, inner: SQL, q: ListQuery, o: Options): Promise<ListPage> {
  const column = (name: string) => sql.raw(`t."${name}"`);
  const sort = q.sort && o.sorts.includes(q.sort.replace(/^-/, '')) ? q.sort : o.fallback;
  const down = sort.startsWith('-');
  const by = column(sort.replace(/^-/, ''));
  const cur = q.cursor ? decodeCursor(q.cursor, cursorShape) : undefined;
  if (cur && cur[0] !== sort) throw new AppError('invalid', 'Invalid cursor.');

  const found: SQL[] = [sql`true`];
  if (q.q && o.search) found.push(sql`concat_ws(' ', ${sql.join(o.search.map((c) => sql`${column(c)}::text`), sql`, `)}) ilike ${like(q.q)}`);
  const searched = sql.join(found, sql` and `);
  const where = [searched];
  if (q.status && o.status) where.push(sql`t."status"::text = ${q.status}`);
  const filtered = sql.join(where, sql` and `);
  const after = cur ? sql` and (${by}, t."id") ${sql.raw(down ? '<' : '>')} (${cur[1]}, ${cur[2]})` : sql``;
  const dir = sql.raw(down ? 'desc' : 'asc');

  const rows = async <T>(query: SQL) => ((await tx.execute(query)) as unknown as { rows: T[] }).rows;
  const got = await rows<{ row: Row; key: string }>(
    sql`select to_jsonb(t) as row, ${by}::text as key from (${inner}) t where ${filtered}${after} order by ${by} ${dir}, t."id" ${dir} limit ${q.limit + 1}`,
  );
  const page = toPage(got, q.limit, (r) => [sort, r.key, String(r.row.id)]);
  const items = page.items.map(({ row }) => {
    for (const m of o.money ?? []) if (row[m] !== null) row[m] = String(row[m]);
    return row;
  });
  const out: ListPage = { items, nextCursor: page.nextCursor, sortable: o.sorts };
  if (cur) return out;
  const tally = await rows<{ status: string; n: number }>(sql`select ${o.status ? sql`t."status"::text` : sql`''`} as status, count(*)::int as n from (${inner}) t where ${searched} group by 1`);
  out.total = tally.filter((r) => !q.status || !o.status || r.status === q.status).reduce((n, r) => n + r.n, 0);
  if (o.status) out.counts = Object.fromEntries(tally.map((r) => [r.status, r.n]));
  return out;
}
