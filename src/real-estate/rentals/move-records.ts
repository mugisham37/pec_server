/** Data move for the split registers: run once, after the new tables exist. Safe to repeat. */
import { getTableColumns, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { REGISTER_TABLES, rentalRecords } from '../../database/schema/rentals.js';
import { tableName } from './records.js';

const snake = (name: string) => name.replace(/[A-Z]/g, (c) => `_${c.toLowerCase()}`);
const cols = Object.keys(getTableColumns(rentalRecords)).filter((c) => c !== 'kind').map(snake).join(', ');

/** In dependency order (meters before readings, pools before their runs): the same text goes into the migration. */
export const MOVE_STATEMENTS = Object.keys(REGISTER_TABLES).flatMap((kind) => [
  `insert into ${tableName(kind)} (${cols}) select ${cols} from real_estate.rental_records where kind = '${kind}' on conflict (id) do nothing`,
  `delete from real_estate.rental_records r where r.kind = '${kind}' and exists (select 1 from ${tableName(kind)} n where n.id = r.id)`,
]);

export async function moveRentalRecords(tx: Tx) {
  for (const statement of MOVE_STATEMENTS) await tx.execute(sql.raw(statement));
}
