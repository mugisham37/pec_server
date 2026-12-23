/** Keyset paging on any non-null SQL expression with the row id as tie-break. Used by real-estate, events and ecommerce. */
import { asc, desc, sql, type SQL, type SQLWrapper } from 'drizzle-orm';
import { z } from 'zod';
import { decodeCursor, toPage } from '../shared/pagination.js';
import { AppError } from '../shared/errors.js';

const cursorShape = z.tuple([z.string(), z.string(), z.uuid()]);

export function keyset(q: { sort?: string; cursor?: string }, keys: Record<string, SQLWrapper>, fallback: string, id: SQLWrapper) {
  const sort = q.sort && Object.hasOwn(keys, q.sort.replace(/^-/, '')) ? q.sort : fallback;
  const down = sort.startsWith('-');
  // Nested so drizzle never strips the table name from a column inside a subquery.
  const expr = sql`${keys[sort.replace(/^-/, '')]}`;
  const cur = q.cursor ? decodeCursor(q.cursor, cursorShape) : undefined;
  if (cur && cur[0] !== sort) throw new AppError('invalid', 'Invalid cursor.');
  const dir = down ? desc : asc;
  return {
    after: cur ? sql`(${expr}, ${id}) ${sql.raw(down ? '<' : '>')} (${cur[1]}, ${cur[2]})` : undefined,
    orderBy: [dir(expr), dir(id)] as [SQL, SQL],
    /** Select this as `key` next to `id`. */
    key: sql<string>`(${expr})::text`,
    page: <T extends { id: string; key: string }>(rows: T[], limit: number) => toPage(rows, limit, (r) => [sort, r.key, r.id]),
  };
}

/** `%needle%` with LIKE wildcards taken literally. */
export const like = (q: string) => `%${q.replace(/[\\%_]/g, '\\$&')}%`;
