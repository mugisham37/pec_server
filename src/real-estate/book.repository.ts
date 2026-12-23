/** Loads the real-estate records and maps rows to what views.ts and the responses use (no company_id, no ciphertext). */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import {
  commissionRates,
  landlords,
  leases,
  maintenanceTickets,
  payouts,
  properties,
  rentInvoices,
  rentPayments,
  tenants,
  units,
} from '../database/schema/real-estate.js';
import { rentalRecords } from '../database/schema/rentals.js';
import { kigaliDate } from '../domain/dates.js';
import type { Lease } from '../domain/real-estate.js';
import { decrypt } from '../shared/auth/secrets.js';
import { AppError } from '../shared/errors.js';

const clean = <T extends { companyId: string }>({ companyId: _, ...row }: T) => row;
const landlordRow = (r: typeof landlords.$inferSelect) => ({ ...clean(r), contact: r.contact as { phone?: string; email?: string }, bank: r.bank as { name: string; accountMasked: string } });
const leaseRow = (r: typeof leases.$inferSelect) => ({ ...clean(r), lateFee: r.lateFee as Lease['lateFee'] | null, moveIn: r.moveIn as Lease['moveIn'] | null, notice: r.notice as Lease['notice'] | null });
const paymentRow = (r: typeof rentPayments.$inferSelect) => ({ ...clean(r), paidOn: kigaliDate(r.paidAt) });
const ticketRow = (r: typeof maintenanceTickets.$inferSelect) => {
  const { undo: _, ...row } = clean(r);
  return { ...row, resolvedOn: r.resolvedAt ? kigaliDate(r.resolvedAt) : null };
};
const payoutRow = (r: typeof payouts.$inferSelect) => ({ ...clean(r), paidOn: r.paidAt ? kigaliDate(r.paidAt) : null });

export type LandlordRow = ReturnType<typeof landlordRow>;
export type PropertyRow = Omit<typeof properties.$inferSelect, 'companyId'>;
export type UnitRow = Omit<typeof units.$inferSelect, 'companyId'>;
export type LeaseRow = ReturnType<typeof leaseRow>;
export type InvoiceRow = Omit<typeof rentInvoices.$inferSelect, 'companyId'>;
export type PaymentRow = ReturnType<typeof paymentRow>;
export type TicketRow = ReturnType<typeof ticketRow>;
export type PayoutRow = ReturnType<typeof payoutRow>;
export type Scope = { leaseIds: string[]; propertyIds?: never; landlordIds?: never } | { propertyIds: string[]; leaseIds?: never; landlordIds?: never } | { landlordIds: string[]; leaseIds?: never; propertyIds?: never };
export type Book = {
  landlords: LandlordRow[];
  properties: PropertyRow[];
  units: UnitRow[];
  leases: LeaseRow[];
  invoices: InvoiceRow[];
  payments: PaymentRow[];
  tickets: TicketRow[];
  payouts: PayoutRow[];
  rates: Omit<typeof commissionRates.$inferSelect, 'companyId'>[];
};

@Injectable()
export class BookRepository {
  constructor(private readonly config: ConfigService<Env, true>) {}

  /**
   * Live records within a scope (removed units, cancelled charges and reversed payments are left out).
   * The scope is required: company-wide figures are SQL aggregates, never a full load.
   */
  async load(tx: Tx, scope: Scope): Promise<Book> {
    const ids = await this.resolve(tx, scope);
    // One connection per transaction: sequential on purpose.
    const landlordRows = await tx.select().from(landlords).where(inArray(landlords.id, ids.landlords)).orderBy(landlords.name);
    const propertyRows = await tx.select().from(properties).where(inArray(properties.id, ids.properties)).orderBy(properties.name);
    const unitRows = await tx.select().from(units).where(and(isNull(units.deletedAt), ids.units ? inArray(units.id, ids.units) : inArray(units.propertyId, ids.properties)));
    const leaseRows = await tx.select().from(leases).where(ids.leases ? inArray(leases.id, ids.leases) : inArray(leases.unitId, unitRows.map((u) => u.id)));
    const leaseIds = leaseRows.map((l) => l.id);
    const invoiceRows = await tx.select().from(rentInvoices).where(and(isNull(rentInvoices.cancelledAt), inArray(rentInvoices.leaseId, leaseIds)));
    const paymentRows = await tx.select().from(rentPayments).where(and(isNull(rentPayments.reversedAt), inArray(rentPayments.leaseId, leaseIds)));
    // A single-lease command needs no tickets, payouts or rate history.
    const wide = !scope.leaseIds;
    const tickets = wide ? await tx.select().from(maintenanceTickets).where(inArray(maintenanceTickets.propertyId, ids.properties)) : [];
    const payoutRows = wide ? await tx.select().from(payouts).where(inArray(payouts.landlordId, ids.landlords)).orderBy(payouts.createdAt) : [];
    return {
      ...(await this.master(tx, ids.landlords, landlordRows, propertyRows)),
      units: unitRows.map(clean),
      leases: leaseRows.map(leaseRow),
      invoices: invoiceRows.map(clean),
      payments: paymentRows.map(paymentRow),
      tickets: [...tickets.map(ticketRow), ...(wide ? await this.expenses(tx, ids.properties) : [])],
      payouts: payoutRows.map(payoutRow),
    };
  }

  /** Expenses paid for a landlord read like landlord-charged repairs on the statement. */
  private async expenses(tx: Tx, propertyIds: string[]): Promise<TicketRow[]> {
    const rows = await tx.select().from(rentalRecords).where(and(eq(rentalRecords.kind, 'expenses'), inArray(rentalRecords.propertyId, propertyIds)));
    return rows.map((r) => ({ id: r.id, ref: r.ref, propertyId: r.propertyId!, unitId: null, title: r.data.description as string, cost: r.amount, chargeTo: 'landlord', status: 'done', priority: 'low', category: 'other', description: '', reportedAt: r.createdAt, resolvedOn: r.dueOn }) as unknown as TicketRow);
  }

  /** Master data only (what commission rates are read from). All landlords and properties when no ids are given. */
  async master(tx: Tx, landlordIds?: string[], landlordRows?: (typeof landlords.$inferSelect)[], propertyRows?: (typeof properties.$inferSelect)[]) {
    landlordRows ??= await tx.select().from(landlords).orderBy(landlords.name);
    propertyRows ??= await tx.select().from(properties).orderBy(properties.name);
    const rates = await tx.select().from(commissionRates).where(landlordIds && inArray(commissionRates.landlordId, landlordIds));
    return { landlords: landlordRows.map(landlordRow), properties: propertyRows.map(clean), rates: rates.map(clean) };
  }

  private async resolve(tx: Tx, scope: Scope): Promise<{ landlords: string[]; properties: string[]; units?: string[]; leases?: string[] }> {
    if (scope.leaseIds) {
      const rows = await tx
        .select({ unit: units.id, property: properties.id, landlord: properties.landlordId })
        .from(leases)
        .innerJoin(units, eq(units.id, leases.unitId))
        .innerJoin(properties, eq(properties.id, units.propertyId))
        .where(inArray(leases.id, scope.leaseIds));
      const uniq = (k: 'unit' | 'property' | 'landlord') => [...new Set(rows.map((r) => r[k]))];
      return { landlords: uniq('landlord'), properties: uniq('property'), units: uniq('unit'), leases: scope.leaseIds };
    }
    const rows = await tx
      .select({ id: properties.id, landlord: properties.landlordId })
      .from(properties)
      .where(scope.propertyIds ? inArray(properties.id, scope.propertyIds) : inArray(properties.landlordId, scope.landlordIds!));
    return { landlords: scope.landlordIds ?? [...new Set(rows.map((r) => r.landlord))], properties: rows.map((r) => r.id) };
  }

  /** Tenants with the phone decrypted; the national ID only when asked for (detail views). */
  async tenants(tx: Tx, scope: { ids?: string[]; slug?: string } = {}, withId = false) {
    const rows = await tx
      .select()
      .from(tenants)
      .where(and(scope.ids && inArray(tenants.id, scope.ids), scope.slug ? eq(tenants.slug, scope.slug) : undefined))
      .orderBy(tenants.name);
    return rows.map((r) => this.tenant(r, withId));
  }

  tenant(r: typeof tenants.$inferSelect, withId = false) {
    const { phoneEnc, phoneBidx: _p, idNumberEnc, idNumberBidx: _i, ...row } = clean(r);
    const key = this.config.get('PII_KEY', { infer: true });
    return {
      ...row,
      contact: { phone: phoneEnc ? decrypt(key, phoneEnc) : undefined, email: row.email ?? undefined },
      ...(withId && { idNumber: idNumberEnc ? decrypt(key, idNumberEnc) : null }),
    };
  }
}

export const found = <T>(value: T | undefined, what: string): T => {
  if (value === undefined) throw new AppError('not-found', `${what} not found.`);
  return value;
};
