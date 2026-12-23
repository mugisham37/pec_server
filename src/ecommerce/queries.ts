/** SQL twins of `totalOf`, `vatOf` and cost of goods for the `ecommerce.orders` row in scope. Keep in step with ecommerce.rules.ts. */
import { sql } from 'drizzle-orm';

// Raw, fully qualified names: drizzle drops the table name from columns in a single-table select, which would bind to `l`.
const lines = (expr: string, join = '') => `coalesce((select sum(${expr}) from ecommerce.order_lines l ${join} where l.order_id = ecommerce.orders.id), 0)`;
const line = '(l.unit_price * l.qty - l.discount)';
const rest = '(ecommerce.orders.delivery_fee - ecommerce.orders.discount)';

export const orderTotal = sql.raw(`(${lines(line)} - ecommerce.orders.discount + ecommerce.orders.delivery_fee)`);
export const orderVat = sql.raw(`(${lines(`${line} - round(${line} / 1.18)`)} + ${rest} - round(${rest} / 1.18))`);
export const orderCogs = sql.raw(lines('p.cost * l.qty', 'join ecommerce.variants v on v.id = l.variant_id join ecommerce.products p on p.id = v.product_id'));
