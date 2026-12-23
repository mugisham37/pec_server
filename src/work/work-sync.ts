/** Mirrors a module's own record into its work item. A plain function, so callers need no wiring. */
import { sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { workItems } from '../database/schema/work.js';

export type LinkedWork = Omit<typeof workItems.$inferInsert, 'id' | 'entityType' | 'entityId'> & { entityType: string; entityId: string };

/** Upsert by linked record; checklist, photos, time and location set on the work item are kept. */
export async function syncWorkItem(tx: Tx, item: LinkedWork): Promise<string> {
  const { companyId, createdBy, entityType, entityId, type, ...set } = item;
  const [row] = await tx
    .insert(workItems)
    .values(item)
    .onConflictDoUpdate({ target: [workItems.companyId, workItems.entityType, workItems.entityId], set: { ...set, updatedAt: new Date(), version: sql`${workItems.version} + 1` } })
    .returning({ id: workItems.id });
  return row!.id;
}
