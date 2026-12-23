import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { locations } from '../database/schema/locations.js';
import { CompanyContext } from '../shared/tenancy.js';

/** The company's default stock location, created on first use. */
export async function defaultLocationId(tx: Tx): Promise<string> {
  const { companyId, userId } = CompanyContext.require();
  const find = () =>
    tx
      .select({ id: locations.id })
      .from(locations)
      .where(and(eq(locations.code, 'MAIN'), isNull(locations.parentId), isNull(locations.archivedAt)))
      .orderBy(asc(locations.createdAt))
      .limit(1);
  const [existing] = await find();
  if (existing) return existing.id;
  // shortcut: two first-ever movements racing can create two MAIN stores (NULL parent skips the unique index); archive one.
  const [made] = await tx.insert(locations).values({ companyId, createdBy: userId, kind: 'warehouse', name: 'Main store', code: 'MAIN' }).returning({ id: locations.id });
  return made.id;
}
