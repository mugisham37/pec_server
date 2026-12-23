import { Injectable } from '@nestjs/common';
import { and, eq, getTableColumns, ilike, inArray, isNotNull, isNull, or, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { bills, contracts, documentLinks, documents, events, invoices, leases, receipts, requisitions, taxReturns, users } from '../database/schema/index.js';
import { keyset } from '../shared/pagination.js';
import { addDays } from '../domain/dates.js';
import { CONTRACT_EXPIRING_DAYS, FOLDER_DEPT, isRecentSince, type DocFolder } from './documents.rules.js';

export type DocumentRow = typeof documents.$inferSelect;
export type Visibility = { userId: string; level: 'own' | 'department' | 'all'; department?: string; seesConfidential: boolean };
export type DocumentFilter = { folder?: DocFolder; tag?: string; smart?: 'recent' | 'expiring'; q?: string; entityType?: string; entityId?: string };

const linked = (where: SQL) =>
  sql`exists (select 1 from ${documentLinks} where ${documentLinks.documentId} = ${documents.id} and ${where})`;

/** From the linked contract or requisition, else the folder. */
const department = sql<string | null>`coalesce(
  (select ${contracts.departmentId}::text from ${documentLinks} join ${contracts} on ${contracts.id} = ${documentLinks.entityId}
    where ${documentLinks.documentId} = ${documents.id} and ${documentLinks.entityType} = 'contract' limit 1),
  (select ${requisitions.departmentId}::text from ${documentLinks} join ${requisitions} on ${requisitions.id} = ${documentLinks.entityId}
    where ${documentLinks.documentId} = ${documents.id} and ${documentLinks.entityType} = 'requisition' limit 1),
  case ${documents.folder}::text ${sql.join(Object.entries(FOLDER_DEPT).map(([f, d]) => sql`when ${f} then ${d}`), sql` `)} end)`;

function visible(v: Visibility) {
  const own = eq(documents.uploaderId, v.userId);
  return and(
    v.seesConfidential ? undefined : or(eq(documents.confidential, false), own),
    v.level === 'own' ? own : v.level === 'department' ? or(own, v.department ? sql`${department} = ${v.department}` : undefined) : undefined,
  );
}

@Injectable()
export class DocumentsRepository {
  async list(tx: Tx, v: Visibility, f: DocumentFilter, today: string, limit: number, sort?: string, cursor?: string) {
    const k = keyset(sort, { name: documents.name, uploadedAt: documents.uploadedAt, sizeBytes: documents.sizeBytes }, '-uploadedAt', documents.id, cursor);
    const rows = await tx
      .select({ ...getTableColumns(documents), cursorKey: k.key })
      .from(documents)
      .where(
        and(
          k.after,
          isNull(documents.deletedAt),
          visible(v),
          f.folder && eq(documents.folder, f.folder),
          f.tag ? sql`${f.tag} = any(${documents.tags})` : undefined,
          f.q ? ilike(documents.name, `%${f.q.replace(/[\\%_]/g, '\\$&')}%`) : undefined,
          f.entityType && f.entityId ? linked(sql`${documentLinks.entityType} = ${f.entityType} and ${documentLinks.entityId} = ${f.entityId}`) : undefined,
          f.smart === 'recent' ? sql`${documents.uploadedAt} >= ${isRecentSince(today)}::date` : undefined,
          f.smart === 'expiring'
            ? linked(sql`${documentLinks.entityType} = 'contract' and ${documentLinks.entityId} in (select ${contracts.id} from ${contracts}
                where ${contracts.status} = 'active' and ${contracts.end} between ${today} and ${addDays(today, CONTRACT_EXPIRING_DAYS)})`)
            : undefined,
        ),
      )
      .orderBy(...k.orderBy)
      .limit(limit + 1);
    return k.page(rows, limit);
  }

  /** Uploader, owning department and whether the linked contract ends soon. */
  extras(tx: Tx, ids: string[], today: string) {
    if (!ids.length) return Promise.resolve([]);
    return tx
      .select({
        id: documents.id,
        uploaderName: users.name,
        department,
        expiring: sql<boolean>`${linked(sql`${documentLinks.entityType} = 'contract' and ${documentLinks.entityId} in (select ${contracts.id} from ${contracts}
          where ${contracts.status} = 'active' and ${contracts.end} between ${today} and ${addDays(today, CONTRACT_EXPIRING_DAYS)})`)}`,
      })
      .from(documents)
      .leftJoin(users, eq(users.id, documents.uploaderId))
      .where(inArray(documents.id, ids));
  }

  /** "Contract · CTR-…" and its page, per linked record id. */
  async linkLabels(tx: Tx, links: { entityType: string; entityId: string }[]) {
    const ids = (type: string) => links.filter((l) => l.entityType === type).map((l) => l.entityId);
    const out = new Map<string, { label: string; href: string }>();
    if (ids('contract').length)
      for (const r of await tx.select({ id: contracts.id, ref: contracts.ref }).from(contracts).where(inArray(contracts.id, ids('contract'))))
        out.set(r.id, { label: `Contract · ${r.ref}`, href: `/contracts/${r.ref}` });
    if (ids('requisition').length)
      for (const r of await tx.select({ id: requisitions.id, ref: requisitions.ref }).from(requisitions).where(inArray(requisitions.id, ids('requisition'))))
        out.set(r.id, { label: `Requisition · ${r.ref}`, href: `/requisitions/${r.ref}` });
    if (ids('tax-return').length)
      for (const r of await tx.select({ id: taxReturns.id, type: taxReturns.type, period: taxReturns.period }).from(taxReturns).where(inArray(taxReturns.id, ids('tax-return')))) {
        const page = r.type === 'rssb' ? 'paye' : r.type;
        out.set(r.id, { label: `${r.type.toUpperCase()} return · ${r.period}`, href: ['vat', 'paye', 'wht'].includes(page) ? `/taxes/${page}/${r.period}` : '/taxes?type=cit' });
      }
    if (ids('event').length)
      for (const r of await tx.select({ id: events.id, name: events.name, slug: events.slug }).from(events).where(inArray(events.id, ids('event'))))
        out.set(r.id, { label: `Event · ${r.name}`, href: `/events/${r.slug}` });
    if (ids('lease').length)
      for (const r of await tx.select({ id: leases.id, ref: leases.ref }).from(leases).where(inArray(leases.id, ids('lease'))))
        out.set(r.id, { label: `Lease · ${r.ref}`, href: `/real-estate/leases/${r.ref}` });
    if (ids('bill').length)
      for (const r of await tx.select({ id: bills.id, ref: bills.ref, supplier: bills.supplierName }).from(bills).where(inArray(bills.id, ids('bill'))))
        out.set(r.id, { label: `Bill · ${r.supplier}`, href: `/finance/bills?status=all&bill=${r.ref}` });
    if (ids('invoice').length)
      for (const r of await tx.select({ id: invoices.id, ref: invoices.ref }).from(invoices).where(inArray(invoices.id, ids('invoice'))))
        out.set(r.id, { label: `Invoice · ${r.ref}`, href: `/finance/invoices/${r.ref}` });
    return out;
  }

  /** Visible rows with their owning department, locked for a following write. */
  find(tx: Tx, v: Visibility, ids: string[], deleted = false) {
    return tx
      .select({ doc: documents, department })
      .from(documents)
      .where(and(inArray(documents.id, ids), deleted ? isNotNull(documents.deletedAt) : isNull(documents.deletedAt), visible(v)))
      .for('update', { of: documents });
  }

  links(tx: Tx, documentIds: string[]) {
    return documentIds.length ? tx.select().from(documentLinks).where(inArray(documentLinks.documentId, documentIds)) : Promise.resolve([]);
  }

  /** Includes deleted rows: they still hold their name and can be restored. */
  async namesIn(tx: Tx, folder: DocFolder) {
    const rows = await tx.select({ name: documents.name }).from(documents).where(eq(documents.folder, folder));
    return rows.map((r) => r.name);
  }

  async update(tx: Tx, id: string, version: number, set: Partial<typeof documents.$inferInsert>) {
    const [row] = await tx
      .update(documents)
      .set({ ...set, version: version + 1 })
      .where(and(eq(documents.id, id), eq(documents.version, version)))
      .returning();
    return row;
  }

  async setLink(tx: Tx, companyId: string, documentId: string, userId: string, link: { entityType: string; entityId: string } | null) {
    await tx.delete(documentLinks).where(eq(documentLinks.documentId, documentId));
    if (link) await tx.insert(documentLinks).values({ ...link, companyId, documentId, createdBy: userId });
  }

  /** Records that should have a file and don't. */
  async missing(tx: Tx) {
    const none = (type: string, id: SQL) =>
      sql`not exists (select 1 from ${documentLinks} join ${documents} on ${documents.id} = ${documentLinks.documentId}
        where ${documentLinks.entityType} = ${type} and ${documentLinks.entityId} = ${id} and ${documents.deletedAt} is null)`;
    const paid = await tx
      .select({ id: requisitions.id, ref: requisitions.ref, title: requisitions.title })
      .from(requisitions)
      .where(and(eq(requisitions.status, 'paid'), sql`not exists (select 1 from ${receipts} where ${receipts.requisitionId} = ${requisitions.id})`));
    const returns = await tx
      .select({ id: taxReturns.id, type: taxReturns.type, period: taxReturns.period, acknowledgement: taxReturns.acknowledgement })
      .from(taxReturns)
      .where(and(sql`${taxReturns.status} <> 'draft'`, none('tax-return', sql`${taxReturns.id}`)));
    const active = await tx
      .select({ id: contracts.id, ref: contracts.ref, title: contracts.title })
      .from(contracts)
      .where(and(eq(contracts.status, 'active'), none('contract', sql`${contracts.id}`)));
    return { paid, returns, active };
  }
}
