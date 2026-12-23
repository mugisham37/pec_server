import { asc, desc, sql, type AnyColumn, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import { AppError } from './errors.js';

/** Extend per list: `pageQuerySchema.extend({ status: ... })`. */
export const pageQuerySchema = z.object({
  cursor: z.string().max(512).optional(),
  limit: z.coerce.number().int().min(1).max(100).default(20),
  sort: z.string().max(64).optional(),
});
export type PageQuery = z.infer<typeof pageQuerySchema>;
export type Page<T> = { items: T[]; nextCursor: string | null; total?: number };

export const encodeCursor = (value: unknown): string => Buffer.from(JSON.stringify(value)).toString('base64url');

/** The cursor comes from the client: always validate it against the list's own shape. */
export function decodeCursor<S extends z.ZodType>(cursor: string, schema: S): z.output<S> {
  try {
    return schema.parse(JSON.parse(Buffer.from(cursor, 'base64url').toString()));
  } catch {
    throw new AppError('invalid', 'Invalid cursor.');
  }
}

/** Query `limit + 1` rows, pass them here: the extra row only says there is a next page. */
export function toPage<T>(rows: T[], limit: number, cursorOf: (last: T) => unknown): Page<T> {
  const items = rows.slice(0, limit);
  return { items, nextCursor: rows.length > limit ? encodeCursor(cursorOf(items[items.length - 1])) : null };
}

/** Offset cursor for lists the caller can sort by any column. shortcut: rows can shift between pages; use keyset if that bites. */
export const offsetOf = (cursor?: string) => (cursor ? decodeCursor(cursor, z.number().int().nonnegative()) : 0);

/** `sort=name` / `sort=-name` against an allow-list; `tie` keeps the order stable. */
export function orderBySort(sort: string | undefined, columns: Record<string, AnyColumn | SQL>, fallback: SQL, tie: AnyColumn): SQL[] {
  const key = sort?.replace(/^-/, '') ?? '';
  const column = Object.hasOwn(columns, key) ? columns[key] : undefined;
  return [column ? (sort!.startsWith('-') ? desc(column) : asc(column)) : fallback, desc(tie)];
}

/** Comma-separated filter values, like the URL. */
export const csv = (v: string | undefined) => (v ? v.split(',') : undefined);

/** Sort + slice for lists whose columns are computed in memory. shortcut: every row is built per page; move to SQL past a few thousand. */
export function pageArray<T>(rows: T[], q: PageQuery, keys: Record<string, (row: T) => string | number | bigint>, fallback: string) {
  const sort = q.sort && Object.hasOwn(keys, q.sort.replace(/^-/, '')) ? q.sort : fallback;
  const key = keys[sort.replace(/^-/, '')]!;
  const dir = sort.startsWith('-') ? -1 : 1;
  const sorted = [...rows].sort((a, b) => {
    const x = key(a);
    const y = key(b);
    return dir * (typeof x === 'string' ? x.localeCompare(y as string) : x < (y as number) ? -1 : x > (y as number) ? 1 : 0);
  });
  const offset = offsetOf(q.cursor);
  return { ...toPage(sorted.slice(offset, offset + q.limit + 1), q.limit, () => offset + q.limit), total: rows.length };
}

/**
 * Keyset paging for a list sorted by any allow-listed, non-null column or expression; `id` breaks ties.
 * Select `cursorKey: k.key` with each row, filter by `k.after`, order by `k.orderBy`, finish with `k.page`.
 */
export function keyset(sort: string | undefined, columns: Record<string, AnyColumn | SQL>, fallback: string, id: AnyColumn, cursor?: string) {
  const picked = sort && Object.hasOwn(columns, sort.replace(/^-/, '')) ? sort : fallback;
  const down = picked.startsWith('-');
  const column = columns[picked.replace(/^-/, '')]!;
  let after: SQL | undefined;
  if (cursor) {
    const [by, value, last] = decodeCursor(cursor, z.tuple([z.string(), z.string(), z.uuid()]));
    if (by !== picked) throw new AppError('invalid', 'Invalid cursor.');
    after = down ? sql`(${column}, ${id}) < (${value}, ${last})` : sql`(${column}, ${id}) > (${value}, ${last})`;
  }
  const dir = down ? desc : asc;
  return {
    after,
    orderBy: [dir(column), dir(id)],
    /** As text, so timestamps keep their microseconds. */
    key: sql<string>`(${column})::text`,
    page<T extends { cursorKey: string }>(rows: T[], limit: number, idOf = (row: T) => (row as unknown as { id: string }).id) {
      const page = toPage(rows, limit, (row) => [picked, row.cursorKey, idOf(row)]);
      return { ...page, items: page.items.map(({ cursorKey: _, ...row }) => row) };
    },
  };
}
