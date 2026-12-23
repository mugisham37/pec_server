import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import {
  accounts,
  bankStatementLines,
  companyProfile,
  customers,
  importJobs,
  importRows,
  landlords,
  leases,
  monthCloses,
  products,
  properties,
  suppliers,
  tenants,
  units,
  users,
} from '../database/schema/index.js';
import type { ImportContext } from '../domain/import-rules.js';
import { personKey, type ImportType } from '../domain/import.js';
import { decrypt } from '../shared/auth/secrets.js';
import { orderBySort } from '../shared/pagination.js';

export type Job = typeof importJobs.$inferSelect;

@Injectable()
export class ImportsRepository {
  async list(tx: Tx, types: ImportType[], offset: number, limit: number, sort?: string) {
    const rows = await tx
      .select({ job: importJobs, byName: users.name })
      .from(importJobs)
      .leftJoin(users, eq(users.id, importJobs.byId))
      .where(inArray(importJobs.type, types))
      .orderBy(...orderBySort(sort, { fileName: importJobs.fileName, at: importJobs.createdAt, rowCount: importJobs.rowCount }, desc(importJobs.createdAt), importJobs.id))
      .limit(limit)
      .offset(offset);
    return rows.map(({ job, byName }) => ({ ...job, byName }));
  }

  /** Name and page of the records a job created; missing ids were removed since. */
  async records(tx: Tx, created: { type: string; id: string }[]) {
    const ids = (type: string) => created.filter((l) => l.type === type).map((l) => l.id);
    const out: { type: string; id: string; label: string; href?: string }[] = [];
    const add = (type: string, rows: { id: string; label: string; href?: string }[]) => out.push(...rows.map((r) => ({ type, ...r })));
    if (ids('tenant').length)
      add('tenant', (await tx.select().from(tenants).where(inArray(tenants.id, ids('tenant')))).map((r) => ({ id: r.id, label: r.name, href: `/real-estate/tenants/${r.slug}` })));
    if (ids('lease').length)
      add('lease', (await tx.select().from(leases).where(inArray(leases.id, ids('lease')))).map((r) => ({ id: r.id, label: `Lease ${r.ref}`, href: `/real-estate/leases/${r.ref}` })));
    if (ids('property').length)
      add('property', (await tx.select().from(properties).where(inArray(properties.id, ids('property')))).map((r) => ({ id: r.id, label: r.name, href: `/real-estate/properties/${r.slug}` })));
    if (ids('unit').length) add('unit', (await tx.select().from(units).where(inArray(units.id, ids('unit')))).map((r) => ({ id: r.id, label: `Unit ${r.label}` })));
    if (ids('product').length)
      add('product', (await tx.select().from(products).where(inArray(products.id, ids('product')))).map((r) => ({ id: r.id, label: `${r.name} · ${r.sku}`, href: `/ecommerce/products/${r.sku}` })));
    if (ids('customer').length)
      add('customer', (await tx.select().from(customers).where(inArray(customers.id, ids('customer')))).map((r) => ({ id: r.id, label: r.name, href: `/ecommerce/customers/${r.slug}` })));
    if (ids('supplier').length)
      add('supplier', (await tx.select().from(suppliers).where(inArray(suppliers.id, ids('supplier')))).map((r) => ({ id: r.id, label: r.name, href: `/ecommerce/suppliers/${r.slug}` })));
    if (ids('account').length)
      add('account', (await tx.select().from(accounts).where(inArray(accounts.id, ids('account')))).map((r) => ({ id: r.id, label: r.name, href: `/finance/accounts?account=${r.slug}` })));
    if (ids('statement-line').length)
      add('statement-line', (await tx.select().from(bankStatementLines).where(inArray(bankStatementLines.id, ids('statement-line')))).map((r) => ({ id: r.id, label: `${r.date} · ${r.description}` })));
    return out;
  }

  async find(tx: Tx, id: string, lock = false): Promise<Job | undefined> {
    const query = tx.select().from(importJobs).where(eq(importJobs.id, id));
    const [job] = await (lock ? query.for('update') : query);
    return job;
  }

  async insert(tx: Tx, job: typeof importJobs.$inferInsert, data: Record<string, string>[]) {
    const [row] = await tx.insert(importJobs).values(job).returning();
    for (let i = 0; i < data.length; i += 500) {
      await tx.insert(importRows).values(data.slice(i, i + 500).map((d, n) => ({ companyId: job.companyId, importJobId: row.id, row: i + n + 1, data: d })));
    }
    return row;
  }

  async update(tx: Tx, id: string, set: Partial<typeof importJobs.$inferInsert>) {
    const [row] = await tx
      .update(importJobs)
      .set({ ...set, version: sql`${importJobs.version} + 1` })
      .where(eq(importJobs.id, id))
      .returning();
    return row;
  }

  rows(tx: Tx, jobId: string) {
    return tx
      .select({ row: importRows.row, data: importRows.data, issues: importRows.issues })
      .from(importRows)
      .where(eq(importRows.importJobId, jobId))
      .orderBy(asc(importRows.row));
  }

  setRow(tx: Tx, jobId: string, row: number, set: { data?: Record<string, string>; issues?: unknown }) {
    return tx.update(importRows).set(set).where(and(eq(importRows.importJobId, jobId), eq(importRows.row, row)));
  }

  /** Lookups for the shared row checker (pec_web `data/selectors/import.ts`). */
  async context(tx: Tx, type: ImportType, today: string, piiKey: string): Promise<ImportContext> {
    const [profile] = await tx.select({ booksStart: companyProfile.booksStart }).from(companyProfile);
    const locked = await tx.select({ period: monthCloses.period }).from(monthCloses).where(eq(monthCloses.status, 'locked'));
    // Running or signed-to-start leases both take the unit.
    const occupied = new Map(
      (
        await tx
          .select({ unitId: leases.unitId, name: tenants.name })
          .from(leases)
          .innerJoin(tenants, eq(tenants.id, leases.tenantId))
          .where(and(eq(leases.status, 'active'), sql`${leases.end} >= ${today}`))
      ).map((l) => [l.unitId, l.name]),
    );
    const unitRows = await tx.select({ id: units.id, propertyId: units.propertyId, label: units.label }).from(units);

    const people: ImportContext['people'] = [];
    if (type === 'tenants' || type === 'customers') {
      const open = (sealed: string | null) => (sealed ? decrypt(piiKey, sealed) : undefined);
      const t = await tx.select({ id: tenants.id, name: tenants.name, phone: tenants.phoneEnc, nationalId: tenants.idNumberEnc }).from(tenants);
      for (const p of t) {
        const phone = open(p.phone);
        const nationalId = open(p.nationalId)?.replace(/\D/g, '');
        if (nationalId?.length === 16) people.push({ key: personKey({ nationalId, name: p.name }), id: p.id, label: p.name });
        people.push({ key: personKey({ phone, name: p.name }), id: p.id, label: p.name });
      }
      const c = await tx.select({ id: customers.id, name: customers.name, phone: customers.phoneEnc, tin: customers.tin }).from(customers);
      for (const p of c) people.push({ key: personKey({ nationalId: p.tin ?? undefined, phone: open(p.phone), name: p.name }), id: p.id, label: p.name });
    }
    const statementKeys =
      type === 'transactions'
        ? (await tx.select().from(bankStatementLines)).map((l) => ({
            key: `${l.date}|${l.amount}|${l.description.toLowerCase()}|${l.accountId}`,
            id: l.id,
            label: l.description,
          }))
        : [];

    return {
      today,
      booksStart: profile?.booksStart ?? undefined,
      lockedMonths: locked.map((m) => m.period),
      properties: await tx.select({ id: properties.id, name: properties.name, district: properties.district }).from(properties),
      units: unitRows.map((u) => ({ ...u, occupiedBy: occupied.get(u.id) })),
      landlords: await tx.select({ id: landlords.id, name: landlords.name }).from(landlords),
      suppliers: await tx.select({ id: suppliers.id, name: suppliers.name, tin: suppliers.tin }).from(suppliers),
      accounts: await tx.select({ id: accounts.id, name: accounts.name, numberMasked: accounts.numberMasked }).from(accounts),
      people,
      skus: (await tx.select({ id: products.id, sku: products.sku, name: products.name }).from(products)).map((p) => ({ key: p.sku.toUpperCase(), id: p.id, label: p.name })),
      statementKeys,
    };
  }
}
