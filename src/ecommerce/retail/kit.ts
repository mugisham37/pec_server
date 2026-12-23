import type { z } from 'zod';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { AppError } from '../../shared/errors.js';
import type { ListPage, ListQuery } from './page.js';

export type Body = Record<string, unknown>;
export type Row = Record<string, unknown> & { id: string };
/** One screen section: `GET /{section}`, `POST /{section}`, `POST /{section}/{id}/{verb}`. */
export type Section = {
  /** A plain array is for short setup lists; the controller slices it. */
  list: (user: SessionUser, q: ListQuery) => Promise<Row[] | ListPage>;
  create?: (user: SessionUser, body: Body) => Promise<unknown>;
  verbs?: Record<string, (user: SessionUser, id: string, body: Body) => Promise<unknown>>;
};

/** Forms post empty strings for untouched optional fields; they mean "not given". */
export function parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
  const clean = Object.fromEntries(Object.entries((body ?? {}) as Body).filter(([, v]) => v !== ''));
  const r = schema.safeParse(clean);
  if (!r.success) throw new AppError('invalid', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
  return r.data;
}

/** "SKU, qty[, price]" per line, the way a form's text box sends an order. */
export function parseLines(text: string) {
  const lines = text
    .split(/\r?\n|;/)
    .map((l) => l.trim())
    .filter(Boolean)
    .map((l) => {
      const [sku, qty, price] = l.split(/[,\t]/).map((x) => x.trim());
      if (!sku || !/^[1-9]\d{0,5}$/.test(qty ?? '') || (price && !/^\d{1,15}$/.test(price))) throw new AppError('invalid', `Write each line as "SKU, quantity" (got "${l}").`);
      return { sku, qty: Number(qty), price: price ? BigInt(price) : undefined };
    });
  if (!lines.length) throw new AppError('invalid', 'Add at least one line.');
  if (new Set(lines.map((l) => l.sku)).size !== lines.length) throw new AppError('invalid', 'List each SKU once.');
  return lines;
}
