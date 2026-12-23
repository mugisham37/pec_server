/** Small lookups and fields several registers share. */
import { and, eq, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { leases, properties, tenants, units } from '../../database/schema/real-estate.js';
import { AppError } from '../../shared/errors.js';

export const str = z.string().trim().max(2000);
export const req = str.min(1);
export const day = z.iso.date();
export const phone = z.string().regex(/^\+?[0-9 ]{9,16}$/, 'Enter a phone number.');
/** A list typed one item per line. */
export const lines = z.union([z.array(z.string()), z.string().transform((s) => s.split('\n').map((l) => l.trim()).filter(Boolean))]).pipe(z.array(z.string().max(500)).max(100));

export function one<T>(rows: T[], what: string): T {
  if (!rows[0]) throw new AppError('not-found', `${what} not found.`);
  return rows[0];
}

export const unitOf = async (tx: Tx, id: string) =>
  one(
    await tx.select({ unit: units, property: properties }).from(units).innerJoin(properties, eq(properties.id, units.propertyId)).where(and(eq(units.id, id), isNull(units.deletedAt))),
    'Unit',
  );

/** A lease (by id or ref) with its unit, property and tenant. */
export const leaseOf = async (tx: Tx, key: string) =>
  one(
    await tx
      .select({ lease: leases, unit: units, property: properties, tenant: tenants })
      .from(leases)
      .innerJoin(units, eq(units.id, leases.unitId))
      .innerJoin(properties, eq(properties.id, units.propertyId))
      .innerJoin(tenants, eq(tenants.id, leases.tenantId))
      .where(z.uuid().safeParse(key).success ? eq(leases.id, key) : eq(leases.ref, key)),
    'Lease',
  );

export type LeaseTerms = {
  escalation?: { type: 'percent' | 'step'; value: number; noticeDays: number };
  currency?: 'RWF' | 'USD';
  rentForeign?: number;
  extras?: { name: string; monthly: number }[];
  breakClause?: string;
  noticeDays?: number;
  documentId?: string;
  /** Last anniversary whose new rent was applied. */
  escalatedOn?: string;
};
export const termsOf = (lease: { terms: unknown }) => (lease.terms ?? {}) as LeaseTerms;
