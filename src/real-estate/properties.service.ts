import { linkParty } from '../parties/link.js';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { Injectable } from '@nestjs/common';
import { and, eq, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { users } from '../database/schema/identity.js';
import { landlords, leases, properties, units } from '../database/schema/real-estate.js';
import { lastPeriods } from '../domain/dates.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { csv, pageArray } from '../shared/pagination.js';
import { SearchService } from '../shared/search/search.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { BookRepository, found, type Book } from './book.repository.js';
import { activity, assertRe, bump, current, linkedDocuments, searchable, updated } from './common.js';
import { keyset, like } from './keyset.js';
import { setRate } from './rates.js';
import type * as s from './real-estate.schemas.js';
import * as v from './views.js';

type NewUnit = s.In<typeof s.newUnit>;

@Injectable()
export class PropertiesService {
  constructor(
    private readonly tx: TxService,
    private readonly books: BookRepository,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly search: SearchService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** The records of one property. */
  private read<T>(slug: string, fn: (tx: Tx, book: Book, asOf: string) => T | Promise<T>) {
    return this.tx.withTx(async (tx) => {
      const [p] = await tx.select({ id: properties.id }).from(properties).where(eq(properties.slug, slug));
      if (!p) throw new AppError('not-found', 'Property not found.');
      return fn(tx, await this.books.load(tx, { propertyIds: [p.id] }), this.clock.today());
    });
  }

  /** One page of property ids in SQL, then only those properties are loaded. */
  private async propertyPage(tx: Tx, query: s.In<typeof s.listQuery> & { status?: 'active' | 'archived'; type?: (typeof properties.$inferSelect)['type']; landlordId?: string }) {
    const k = keyset(query, { name: properties.name, createdAt: properties.createdAt, neighbourhood: properties.neighbourhood }, 'name', properties.id);
    const needle = query.q ? like(query.q) : undefined;
    const where = and(
      query.status ? eq(properties.status, query.status) : undefined,
      query.type ? eq(properties.type, query.type) : undefined,
      query.landlordId ? eq(properties.landlordId, query.landlordId) : undefined,
      needle ? or(ilike(properties.name, needle), ilike(properties.address, needle), ilike(properties.upi, needle)) : undefined,
    );
    const found = await tx.select({ id: properties.id, key: k.key }).from(properties).where(and(where, k.after)).orderBy(...k.orderBy).limit(query.limit + 1);
    const [{ total }] = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(properties).where(where);
    const page = k.page(found, query.limit);
    const ids = page.items.map((r) => r.id);
    const book = await this.books.load(tx, { propertyIds: ids });
    return { nextCursor: page.nextCursor, total, book, rows: ids.map((id) => book.properties.find((p) => p.id === id)!) };
  }

  list(query: s.In<typeof s.propertiesQuery>) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const { book, rows, ...page } = await this.propertyPage(tx, query);
      return { ...page, items: rows.map((p) => ({ ...p, landlord: book.landlords.find((l) => l.id === p.landlordId), occupancy: v.occupancy(book, asOf, p.id) })) };
    });
  }

  /** Filters and sorts on computed figures, so every property is built. shortcut: move to SQL past a few thousand. */
  cards(query: s.In<typeof s.cardsQuery>) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const ids = (await tx.select({ id: properties.id }).from(properties)).map((p) => p.id);
      const book = await this.books.load(tx, { propertyIds: ids });
      const all = book.properties.map((property) => ({ property, landlord: book.landlords.find((l) => l.id === property.landlordId), stats: v.propertyStats(book, property.id, asOf) }));
      const inTab = (r: (typeof all)[number], tab: string) => (tab === 'archived' ? r.property.status === 'archived' : r.property.status === 'active' && (tab === 'all' || r.property.type === tab));
      const tabs = ['all', 'apartments', 'houses', 'offices', 'commercial', 'archived'];
      const needle = query.q?.toLowerCase();
      const [location, landlord, vacancy] = [csv(query.location), csv(query.landlord), csv(query.vacancy)];
      const found = all.filter(
        (r) =>
          (!query.tab || inTab(r, query.tab)) &&
          (!needle || [r.property.name, r.property.neighbourhood, r.property.address, r.landlord?.name, r.property.upi].some((x) => x?.toLowerCase().includes(needle))) &&
          (!location || location.includes(r.property.neighbourhood)) &&
          (!landlord || landlord.includes(r.property.landlordId)) &&
          (!vacancy ||
            vacancy.some((x) => {
              const o = r.stats.occupancy;
              return x === 'vacant' ? o.vacant > 0 : x === 'full' ? o.total > 0 && o.occupied === o.total : x === 'maintenance' ? o.maintenance > 0 : x === 'reserved' && o.reserved > 0;
            })),
      );
      const rate = (r: (typeof all)[number]) => (r.stats.month.due ? Number(r.stats.month.collected) / Number(r.stats.month.due) : 0);
      // Each key already points the way the screen reads it; `-` reverses.
      const page = pageArray(found, query, { occupancy: (r) => -r.stats.occupancy.rate, name: (r) => r.property.name, rent: (r) => -r.stats.rentRoll, collected: (r) => -rate(r), overdue: (r) => -r.stats.overdueAmount }, 'occupancy');
      const active = all.filter((r) => r.property.status === 'active');
      const sum = (rows: typeof all, f: (r: (typeof all)[number]) => number) => rows.reduce((n, r) => n + f(r), 0);
      return {
        ...page,
        counts: Object.fromEntries(tabs.map((t) => [t, all.filter((r) => inTab(r, t)).length])),
        summary: {
          active: active.length,
          units: sum(active, (r) => r.stats.occupancy.total),
          occupied: sum(active, (r) => r.stats.occupancy.occupied),
          vacant: sum(active, (r) => r.stats.occupancy.vacant),
          overdue: v.sumOf(active, (r) => r.stats.overdueAmount),
          locations: [...new Set(active.map((r) => r.property.neighbourhood))].sort(),
          landlords: [...new Map(active.flatMap((r) => (r.landlord ? [[r.landlord.id, r.landlord.name] as const] : []))).entries()].map(([id, name]) => ({ id, name })),
        },
        totals: { rent: v.sumOf(found, (r) => r.stats.rentRoll), overdue: v.sumOf(found, (r) => r.stats.overdueAmount) },
      };
    });
  }

  detail(slug: string) {
    return this.read(slug, async (tx, book, asOf) => {
      const property = found(book.properties.find((p) => p.slug === slug), 'Property');
      const unitIds = new Set(book.units.filter((u) => u.propertyId === property.id).map((u) => u.id));
      const leases = book.leases.filter((l) => unitIds.has(l.unitId));
      const paymentIds = book.payments.filter((p) => leases.some((l) => l.id === p.leaseId)).map((p) => p.id);
      const ids = [property.id, ...unitIds, ...leases.map((l) => l.id)];
      const rows = v.unitRows(book, property.id, asOf);
      const tenants = await this.books.tenants(tx, { ids: leases.map((l) => l.tenantId) });
      const tenant = (id: string) => tenants.find((t) => t.id === id);
      const people = await tx.select({ id: users.id, name: users.name }).from(users);
      return {
        property,
        landlord: book.landlords.find((l) => l.id === property.landlordId),
        stats: v.propertyStats(book, property.id, asOf),
        rows: rows.map((r) => ({ ...r, tenant: r.lease && tenant(r.lease.tenantId) })),
        arrears: v.arrearsRows(book, asOf, property.id).map((r) => ({ ...r, tenant: tenant(r.tenantId) })),
        tickets: book.tickets
          .filter((m) => m.propertyId === property.id && !m.ref.startsWith('EX-')) // landlord expenses are money, not repairs
          .sort((a, b) => b.reportedAt.getTime() - a.reportedAt.getTime())
          .map((m) => ({ ...m, assigneeName: people.find((u) => u.id === m.assigneeId)?.name })),
        leases: leases.map((lease) => ({ lease, tenant: tenant(lease.tenantId), unit: book.units.find((u) => u.id === lease.unitId) })),
        receipts: v.receipts(book).filter((r) => r.propertyId === property.id).map((r) => ({ ...r, tenant: tenant(r.tenantId) })),
        documents: await linkedDocuments(tx, [...ids, ...leases.flatMap((l) => l.contractId ?? [])]),
        activity: await activity(tx, [...ids, ...paymentIds]),
        months: lastPeriods(6, asOf).map((p) => v.propertyMonth(book, property.id, p, asOf)),
      };
    });
  }

  unitDetail(slug: string, label: string) {
    return this.read(slug, async (tx, book, asOf) => {
      const property = found(book.properties.find((p) => p.slug === slug), 'Property');
      const row = found(v.unitRows(book, property.id, asOf).find((r) => r.unit.label === label), `Unit ${label}`);
      const history = book.leases.filter((l) => l.unitId === row.unit.id && l.id !== row.lease?.id);
      const tenants = await this.books.tenants(tx, { ids: [...history, ...(row.lease ? [row.lease] : [])].map((l) => l.tenantId) });
      const tenant = (id: string) => tenants.find((t) => t.id === id);
      return {
        property,
        landlord: book.landlords.find((l) => l.id === property.landlordId),
        ...row,
        tenant: row.lease && tenant(row.lease.tenantId),
        arrears: row.lease && v.leaseArrears(book, row.lease.id, asOf),
        receipts: row.lease ? v.receipts(book).filter((r) => r.leaseId === row.lease!.id) : [],
        history: history.map((lease) => ({ lease, tenant: tenant(lease.tenantId) })),
      };
    });
  }

  create(user: SessionUser, input: s.In<typeof s.createPropertySchema>) {
    assertRe(user, 'create');
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const [landlord] = await tx.select({ id: landlords.id }).from(landlords).where(eq(landlords.id, input.landlordId));
      if (!landlord) throw new AppError('invalid', 'Choose a landlord.');
      const existing = await tx.select({ slug: properties.slug, upi: properties.upi, name: properties.name }).from(properties);
      // The partial unique index closes the race; this gives the friendlier message.
      const dup = input.upi ? existing.find((p) => p.upi === input.upi) : undefined;
      if (dup) throw new AppError('conflict', `This UPI is already used by ${dup.name}. Check the number.`);
      const { units: newUnits, street, ...rest } = input;
      const slug = v.uniqueSlug(input.name, existing.map((p) => p.slug));
      const [row] = await tx
        .insert(properties)
        .values({ ...rest, companyId, createdBy: user.userId, slug, neighbourhood: input.sector, address: [street, input.sector, input.district].filter(Boolean).join(', '), description: input.description ?? '' })
        .returning();
      const made = await this.insertUnits(tx, user, row!.id, newUnits);
      await this.audit.record({ action: 'create', entity: 'property', entityId: row!.id, entityRef: row!.name, summary: `Created ${row!.name} with ${newUnits.length} units` });
      await searchable(this.search, tx, 'property', row!.id, row!.name, `/real-estate/properties/${slug}`, `${row!.address} ${row!.upi}`);
      const { companyId: _, ...property } = row!;
      return { ...property, units: made };
    });
  }

  private async insertUnits(tx: Tx, user: SessionUser, propertyId: string, newUnits: NewUnit[]) {
    const { companyId } = CompanyContext.require();
    const taken = await tx.select({ label: units.label }).from(units).where(and(eq(units.propertyId, propertyId), isNull(units.deletedAt)));
    const seen = new Set(taken.map((u) => u.label.toLowerCase()));
    for (const u of newUnits) {
      if (seen.has(u.label.toLowerCase())) throw new AppError('conflict', `Unit ${u.label} is listed twice.`);
      seen.add(u.label.toLowerCase());
    }
    const rows = await tx.insert(units).values(newUnits.map((u) => ({ ...u, companyId, createdBy: user.userId, propertyId }))).returning();
    return rows.map(({ companyId: _, ...u }) => u);
  }

  addUnits(user: SessionUser, propertyId: string, newUnits: NewUnit[]) {
    assertRe(user, 'create');
    return this.tx.withTx(async (tx) => {
      const [property] = await tx.select().from(properties).where(eq(properties.id, propertyId)).for('update');
      if (!property) throw new AppError('not-found', 'Property not found.');
      const rows = await this.insertUnits(tx, user, propertyId, newUnits);
      await this.audit.record({ action: 'create', entity: 'property', entityId: propertyId, entityRef: property.name, summary: `Added ${rows.length} unit${rows.length === 1 ? '' : 's'}` });
      return rows;
    });
  }

  private async unit(tx: Tx, id: string) {
    const [unit] = await tx.select().from(units).where(eq(units.id, id)).for('update');
    if (!unit) throw new AppError('not-found', 'Unit not found.');
    return unit;
  }

  updateUnit(user: SessionUser, id: string, patch: s.In<typeof s.updateUnitSchema>, match?: number) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const unit = await this.unit(tx, id);
      if (unit.deletedAt) throw new AppError('not-found', 'Unit not found.');
      if (patch.label) {
        const siblings = await tx.select({ id: units.id, label: units.label }).from(units).where(and(eq(units.propertyId, unit.propertyId), isNull(units.deletedAt)));
        if (siblings.some((u) => u.id !== id && u.label.toLowerCase() === patch.label!.toLowerCase())) throw new AppError('conflict', `Unit ${patch.label} already exists.`);
      }
      if (patch.hold) {
        const running = await tx.select().from(leases).where(and(eq(leases.unitId, id), eq(leases.status, 'active')));
        const asOf = this.clock.today();
        if (running.some((l) => l.start <= asOf && l.end >= asOf)) throw new AppError('conflict', `${unit.label} has a tenant. End the lease before putting it on hold.`);
      }
      const { companyId: _, ...row } = updated(await tx.update(units).set({ ...patch, version: bump(units.version) }).where(current(units, id, match)).returning());
      await this.audit.record({ action: 'update', entity: 'unit', entityId: id, entityRef: row.label, summary: `Updated unit ${row.label}` });
      return row;
    });
  }

  /** Soft delete, so `restoreUnit` can undo it. */
  removeUnit(user: SessionUser, id: string) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const unit = await this.unit(tx, id);
      const [lease] = await tx.select({ id: leases.id }).from(leases).where(eq(leases.unitId, id)).limit(1);
      if (lease) throw new AppError('conflict', `${unit.label} has lease history, so it can't be deleted. Put it on hold instead.`);
      await tx.update(units).set({ deletedAt: this.clock.now(), version: bump(units.version) }).where(eq(units.id, id));
      await this.audit.record({ action: 'delete', entity: 'unit', entityId: id, entityRef: unit.label, summary: `Deleted unit ${unit.label}` });
      const { companyId: _, ...row } = unit;
      return row;
    });
  }

  restoreUnit(user: SessionUser, id: string) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const unit = await this.unit(tx, id);
      if (!unit.deletedAt) throw new AppError('conflict', 'This unit was not deleted.');
      // The partial unique index answers 409 if the label was reused meanwhile.
      const [row] = await tx.update(units).set({ deletedAt: null, version: bump(units.version) }).where(eq(units.id, id)).returning();
      await this.audit.record({ action: 'update', entity: 'unit', entityId: id, entityRef: unit.label, summary: `Restored unit ${unit.label}` });
      const { companyId: _, ...out } = row!;
      return out;
    });
  }

  private async property(tx: Tx, id: string) {
    const [property] = await tx.select().from(properties).where(eq(properties.id, id)).for('update');
    if (!property) throw new AppError('not-found', 'Property not found.');
    return property;
  }

  setArchived(user: SessionUser, id: string, archived: boolean) {
    assertRe(user, archived ? 'delete' : 'edit');
    return this.tx.withTx(async (tx) => {
      const p = await this.property(tx, id);
      if (archived) {
        const unitIds = (await tx.select({ id: units.id }).from(units).where(eq(units.propertyId, id))).map((u) => u.id);
        const running = unitIds.length ? await tx.select({ end: leases.end }).from(leases).where(and(inArray(leases.unitId, unitIds), eq(leases.status, 'active'))) : [];
        const count = running.filter((l) => l.end >= this.clock.today()).length;
        if (count) throw new AppError('conflict', `End ${count} active lease${count === 1 ? '' : 's'} first.`);
      }
      const [row] = await tx.update(properties).set({ status: archived ? 'archived' : 'active', version: bump(properties.version) }).where(eq(properties.id, id)).returning();
      await this.audit.record({ action: archived ? 'delete' : 'update', entity: 'property', entityId: id, entityRef: p.name, summary: `${archived ? 'Archived' : 'Restored'} ${p.name}` });
      const { companyId: _, ...out } = row!;
      return out;
    });
  }

  update(user: SessionUser, id: string, patch: s.In<typeof s.updatePropertySchema>, match?: number) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const p = await this.property(tx, id);
      const { commissionPct, ...rest } = patch;
      updated(await tx.update(properties).set({ ...rest, version: bump(properties.version) }).where(current(properties, id, match)).returning({ id: properties.id }));
      if (commissionPct !== undefined) await setRate(tx, { landlordId: p.landlordId, propertyId: id }, p.commissionBps, commissionPct === null ? null : Math.round(commissionPct * 100), this.clock.today());
      const [row] = await tx.select().from(properties).where(eq(properties.id, id));
      await this.audit.record({ action: 'update', entity: 'property', entityId: id, entityRef: row!.name, summary: `Edited ${row!.name}` });
      await searchable(this.search, tx, 'property', id, row!.name, `/real-estate/properties/${row!.slug}`, `${row!.address} ${row!.upi}`);
      const { companyId: _, ...out } = row!;
      return out;
    });
  }

  landlords(query: s.In<typeof s.listQuery>) {
    return this.tx.withTx(async (tx) => {
      const k = keyset(query, { name: landlords.name, createdAt: landlords.createdAt }, 'name', landlords.id);
      const where = query.q ? ilike(landlords.name, like(query.q)) : undefined;
      const found = await tx.select({ row: landlords, id: landlords.id, key: k.key }).from(landlords).where(and(where, k.after)).orderBy(...k.orderBy).limit(query.limit + 1);
      const [{ total }] = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(landlords).where(where);
      const page = k.page(found, query.limit);
      return { ...page, items: page.items.map(({ row: { companyId: _, ...landlord } }) => landlord), total };
    });
  }

  createLandlord(user: SessionUser, input: s.In<typeof s.createLandlordSchema>) {
    assertRe(user, 'create');
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const taken = await tx.select({ slug: landlords.slug }).from(landlords);
      const slug = v.uniqueSlug(input.name, taken.map((l) => l.slug));
      const digits = input.account?.replace(/\D/g, '');
      const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: input.name, kind: input.kind, phone: input.phone, email: input.email, tin: input.tin, role: 'landlord' });
      const [row] = await tx
        .insert(landlords)
        .values({
          companyId,
          createdBy: user.userId,
          slug,
          partyId,
          name: input.name,
          contact: { phone: input.phone, email: input.email },
          tin: input.tin,
          commissionBps: input.commissionBps,
          paymentDay: input.paymentDay,
          bank: { name: input.bankName, accountMasked: digits ? `••${digits.slice(-4)}` : '••0000' },
        })
        .returning();
      await this.audit.record({ action: 'create', entity: 'landlord', entityId: row!.id, entityRef: row!.name, summary: `Added landlord ${row!.name}` });
      await searchable(this.search, tx, 'landlord', row!.id, row!.name, `/real-estate/landlords/${slug}`);
      const { companyId: _, ...out } = row!;
      return out;
    });
  }
}
