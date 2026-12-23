/** Commission agreements are versioned: a change applies from next month, so past statements don't move. */
import { and, eq, isNull } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { commissionRates, landlords, properties } from '../database/schema/real-estate.js';
import { addMonths, periodOf } from '../domain/dates.js';
import { CompanyContext } from '../shared/tenancy.js';
import { bump } from './common.js';

export async function setRate(tx: Tx, scope: { landlordId: string; propertyId?: string }, previous: number | null, bps: number | null, today: string) {
  const { companyId, userId } = CompanyContext.require();
  const { landlordId, propertyId } = scope;
  const same = and(eq(commissionRates.source, 'rent'), propertyId ? eq(commissionRates.propertyId, propertyId) : and(eq(commissionRates.landlordId, landlordId), isNull(commissionRates.propertyId)));
  const effectiveFrom = `${periodOf(addMonths(`${periodOf(today)}-01`, 1))}-01`;
  const row = { companyId, createdBy: userId, landlordId, propertyId, source: 'rent' as const };
  const [history] = await tx.select({ id: commissionRates.id }).from(commissionRates).where(same).limit(1);
  if (!history) await tx.insert(commissionRates).values({ ...row, rateBps: previous, effectiveFrom: '1970-01-01' });
  await tx.delete(commissionRates).where(and(same, eq(commissionRates.effectiveFrom, effectiveFrom)));
  await tx.insert(commissionRates).values({ ...row, rateBps: bps, effectiveFrom });
  if (propertyId) await tx.update(properties).set({ commissionBps: bps, version: bump(properties.version) }).where(eq(properties.id, propertyId));
  else await tx.update(landlords).set({ commissionBps: bps!, version: bump(landlords.version) }).where(eq(landlords.id, landlordId));
}
