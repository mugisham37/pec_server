import { Injectable } from '@nestjs/common';
import { and, eq, gte, ilike, inArray, notInArray, or, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { budgetLines, budgets } from '../database/schema/finance.js';
import { users } from '../database/schema/identity.js';
import { requisitions } from '../database/schema/operations.js';
import { rentalRecords } from '../database/schema/rentals.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { landlords, maintenanceTickets, properties, units } from '../database/schema/real-estate.js';
import { addDays, at, kigaliDate } from '../domain/dates.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { BillsService } from '../finance/bills/bills.service.js';
import { RequisitionsService } from '../operations/requisitions.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { SearchService } from '../shared/search/search.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { syncWorkItem } from '../work/work-sync.js';
import { BookRepository, found, type Book, type TicketRow } from './book.repository.js';
import { assertRe, bump, byKey, current, DEPT, searchable, updated } from './common.js';
import type * as s from './real-estate.schemas.js';
import { checkVersion } from '../finance/finance.shared.js';
import { keyset, like } from './keyset.js';
import * as v from './views.js';

const UNDO_WINDOW_MS = 60_000;
const APPROVED = ['approved', 'paid', 'receipts-submitted', 'reconciled'];
const fmt = (n: bigint) => n.toLocaleString('en-US');
type Ticket = typeof maintenanceTickets.$inferSelect;
type Undo = { at: string; byId: string; previous: Pick<Ticket, 'status' | 'assigneeId' | 'priority' | 'category' | 'vendor' | 'description' | 'dueAt'> & { estCost: string | null } };

/**
 * Over the internal limit PEC's own money needs a requisition. A landlord's repair inside what was already allowed
 * (under the management-agreement limit, or approved by the landlord) does not need a second approval.
 */
export const needsRequisition = (cost: bigint, chargeTo: 'landlord' | 'tenant' | 'pec', ownerAllowed: bigint | null | undefined) =>
  cost > v.MAINTENANCE_LIMIT && !(chargeTo === 'landlord' && ownerAllowed != null && cost <= ownerAllowed);

/** What an assign / board move can change, to put it back. */
const undoOf = (t: Ticket, byId: string, at: Date): Undo => ({
  at: at.toISOString(),
  byId,
  previous: { status: t.status, assigneeId: t.assigneeId, priority: t.priority, category: t.category, vendor: t.vendor, description: t.description, dueAt: t.dueAt, estCost: t.estCost?.toString() ?? null },
});

@Injectable()
export class MaintenanceService {
  constructor(
    private readonly tx: TxService,
    private readonly books: BookRepository,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly search: SearchService,
    private readonly numbering: NumberingService,
    private readonly billsService: BillsService,
    private readonly requisitionsService: RequisitionsService,
    private readonly storage: StorageService,
  ) {}

  /** Photos taken on site, added to the ticket's. */
  async addPhotos(user: SessionUser, ref: string, uploadKeys: string[]) {
    assertRe(user, 'edit');
    const uploads = await Promise.all(uploadKeys.map((k) => this.storage.verifyUpload(k)));
    if (uploads.some((u) => !u.mime.startsWith('image/'))) throw new AppError('invalid', 'Photos must be images.');
    return this.tx.withTx(async (tx) => {
      const t = await this.lock(tx, ref);
      const photos = [...new Set([...(t.photos ?? []), ...uploadKeys])].slice(-30);
      await tx.update(maintenanceTickets).set({ photos, version: bump(maintenanceTickets.version) }).where(eq(maintenanceTickets.id, t.id));
      await this.audit.record({ action: 'update', entity: 'maintenance', entityId: t.id, entityRef: t.ref, summary: `Added photos to ${t.ref}` });
      return { count: photos.length };
    });
  }

  photos(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [t] = await tx.select({ photos: maintenanceTickets.photos }).from(maintenanceTickets).where(byKey(maintenanceTickets, ref));
      if (!t) throw new AppError('not-found', 'Ticket not found.');
      return Promise.all((t.photos ?? []).map(async (key, i) => ({ name: `Photo ${i + 1}`, url: await this.storage.presignDownload(key) })));
    });
  }

  private async views(tx: Tx, book: Book, tickets: TicketRow[]) {
    const userIds = [...new Set(tickets.flatMap((t) => t.assigneeId ?? []))];
    const reqIds = [...new Set(tickets.flatMap((t) => t.requisitionId ?? []))];
    const people = userIds.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, userIds)) : [];
    const reqs = reqIds.length ? await tx.select({ id: requisitions.id, ref: requisitions.ref, status: requisitions.status }).from(requisitions).where(inArray(requisitions.id, reqIds)) : [];
    return tickets.map((ticket) => {
      const property = book.properties.find((p) => p.id === ticket.propertyId)!;
      return {
        ticket,
        property,
        landlord: book.landlords.find((l) => l.id === property.landlordId),
        unit: book.units.find((u) => u.id === ticket.unitId),
        assignee: people.find((u) => u.id === ticket.assigneeId),
        requisition: reqs.find((r) => r.id === ticket.requisitionId),
        sla: v.ticketSla(ticket, this.clock.today()),
      };
    });
  }

  list(query: s.In<typeof s.ticketsQuery>) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const t = maintenanceTickets;
      const k = keyset(
        query,
        {
          reportedAt: t.reportedAt,
          priority: sql`array_position(array['low','medium','high','urgent'], ${t.priority}::text)`,
          status: sql`${t.status}::text`,
          dueAt: sql`coalesce(${t.dueAt}, '9999-12-31'::date)`,
          ref: t.ref,
        },
        '-reportedAt',
        t.id,
      );
      const needle = query.q ? like(query.q) : undefined;
      const where = and(
        query.status ? inArray(t.status, query.status) : undefined,
        query.priority ? inArray(t.priority, query.priority) : undefined,
        query.category ? inArray(t.category, query.category) : undefined,
        query.property ? inArray(t.propertyId, tx.select({ id: properties.id }).from(properties).where(inArray(properties.slug, query.property))) : undefined,
        query.resolvedSince ? or(notInArray(t.status, ['done', 'cancelled']), gte(t.resolvedAt, new Date(at(query.resolvedSince, '00:00')))) : undefined,
        query.propertyId ? eq(t.propertyId, query.propertyId) : undefined,
        query.assigneeId ? eq(t.assigneeId, query.assigneeId) : undefined,
        needle ? or(ilike(t.ref, needle), ilike(t.title, needle), ilike(t.vendor, needle), sql`exists (select 1 from real_estate.properties p where p.id = ${t.propertyId} and p.name ilike ${needle})`) : undefined,
      );
      const found = await tx.select({ id: t.id, propertyId: t.propertyId, key: k.key }).from(t).where(and(where, k.after)).orderBy(...k.orderBy).limit(query.limit + 1);
      const page = k.page(found, query.limit);
      const book = await this.books.load(tx, { propertyIds: [...new Set(page.items.map((r) => r.propertyId))] });
      const items = page.items.map((r) => book.tickets.find((m) => m.id === r.id)!);
      // Counts, KPIs and the people to assign come with the first page only.
      if (query.cursor) return { nextCursor: page.nextCursor, items: await this.views(tx, book, items) };
      const [{ total }] = await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(t).where(where);
      // The KPIs look back 180 days at most: older closed tickets are never read.
      const recent = await tx.select().from(t).where(or(notInArray(t.status, ['done', 'cancelled']), gte(t.resolvedAt, new Date(at(addDays(asOf, -181), '00:00')))));
      const kpiRows = recent.map((r) => ({ ...r, resolvedOn: r.resolvedAt ? kigaliDate(r.resolvedAt) : null }));
      const openRows = recent.filter((r) => r.status !== 'done' && r.status !== 'cancelled');
      const [budget] = await tx
        .select({ total: sql<string>`coalesce(sum(${budgetLines.amount}), 0)` })
        .from(budgetLines)
        .innerJoin(budgets, eq(budgets.id, budgetLines.budgetId))
        .where(and(eq(budgets.departmentId, DEPT), eq(budgets.fiscalYear, Number(asOf.slice(0, 4))), eq(budgetLines.ledgerCode, LEDGER.repairs)));
      const people = await tx.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.status, 'active'), or(eq(users.departmentId, DEPT), eq(users.role, 'ceo'))));
      const kpis = { ...v.maintenanceKpis(kpiRows, BigInt(budget!.total), asOf), unassigned: openRows.filter((r) => r.status === 'open').length, properties: new Set(openRows.map((r) => r.propertyId)).size };
      return { nextCursor: page.nextCursor, total, items: await this.views(tx, book, items), kpis, people };
    });
  }

  get(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select({ propertyId: maintenanceTickets.propertyId }).from(maintenanceTickets).where(eq(maintenanceTickets.ref, ref));
      if (!row) throw new AppError('not-found', 'Ticket not found.');
      const book = await this.books.load(tx, { propertyIds: [row.propertyId] });
      const ticket = found(book.tickets.find((t) => t.ref === ref), 'Ticket');
      const asOf = this.clock.today();
      const lease = ticket.unitId ? book.leases.find((l) => l.unitId === ticket.unitId && v.isActiveLease(l, asOf)) : undefined;
      const [view] = await this.views(tx, book, [ticket]);
      return { ...view!, tenant: lease && (await this.books.tenants(tx, { ids: [lease.tenantId] }))[0], limit: v.MAINTENANCE_LIMIT };
    });
  }

  private async lock(tx: Tx, ref: string) {
    const [t] = await tx.select().from(maintenanceTickets).where(byKey(maintenanceTickets, ref)).for('update');
    if (!t) throw new AppError('not-found', 'Ticket not found.');
    return t;
  }

  private async openTicket(tx: Tx, ref: string) {
    const t = await this.lock(tx, ref);
    if (t.status === 'done' || t.status === 'cancelled') throw new AppError('conflict', 'This ticket is closed.');
    return t;
  }

  private justChanged(t: Ticket, userId: string) {
    const undo = t.undo as Undo | null;
    return undo && undo.byId === userId && this.clock.now().getTime() - Date.parse(undo.at) < 3_000 ? undo : undefined;
  }

  private async work(tx: Tx, t: Ticket) {
    const workItemId = await syncWorkItem(tx, {
      companyId: t.companyId,
      createdBy: t.createdBy,
      type: 'maintenance',
      entityType: 'maintenance',
      entityId: t.id,
      departmentId: DEPT,
      title: `${t.ref} · ${t.title}`,
      description: t.description,
      assigneeUserId: t.assigneeId,
      status: t.status,
      priority: t.priority,
      dueAt: t.dueAt ? new Date(at(t.dueAt, '23:59')) : null,
      slaDueAt: t.dueAt ? new Date(at(t.dueAt, '23:59')) : null,
      completedAt: t.resolvedAt,
    });
    if (t.workItemId !== workItemId) await tx.update(maintenanceTickets).set({ workItemId }).where(eq(maintenanceTickets.id, t.id));
  }

  private out({ companyId: _, undo: _u, ...t }: Ticket) {
    return t;
  }

  private async assignee(tx: Tx, id: string) {
    const [u] = await tx.select({ name: users.name }).from(users).where(eq(users.id, id));
    if (!u) throw new AppError('not-found', 'Person not found.');
    return u.name;
  }

  report(user: SessionUser, input: s.In<typeof s.issueSchema>) {
    assertRe(user, 'create');
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const [property] = await tx.select().from(properties).where(eq(properties.id, input.propertyId));
      if (!property) throw new AppError('not-found', 'Property not found.');
      let where = property.name;
      if (input.unitId) {
        const [unit] = await tx.select().from(units).where(and(eq(units.id, input.unitId), eq(units.propertyId, property.id)));
        if (!unit) throw new AppError('invalid', "That unit isn't in this property.");
        where = `${where} ${unit.label}`;
      }
      if (input.assigneeId) await this.assignee(tx, input.assigneeId);
      const ref = await this.numbering.next(tx, companyId, 'maintenance');
      const [row] = await tx
        .insert(maintenanceTickets)
        .values({
          ...input,
          companyId,
          createdBy: user.userId,
          ref,
          description: input.description ?? '',
          status: input.assigneeId ? 'assigned' : 'open',
          estCost: input.estCost || null,
          reportedAt: this.clock.now(),
          dueAt: addDays(this.clock.today(), v.SLA_DAYS[input.priority]),
        })
        .returning();
      await this.work(tx, row!);
      await this.audit.record({ action: 'create', entity: 'maintenance', entityId: row!.id, entityRef: ref, summary: `Reported ${row!.title} · ${where}` });
      await searchable(this.search, tx, 'maintenance', row!.id, `${ref} · ${row!.title}`, `/real-estate/maintenance/${ref}`, where);
      return { ticket: this.out(row!), where };
    });
  }

  update(user: SessionUser, ref: string, patch: s.In<typeof s.ticketPatchSchema>, match?: number) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const t = await this.openTicket(tx, ref);
      const { assigneeId, ...rest } = patch;
      const who = assigneeId ? await this.assignee(tx, assigneeId) : undefined;
      const status = assigneeId === null && t.status === 'assigned' ? 'open' : assigneeId && t.status === 'open' ? 'assigned' : t.status;
      const after = updated(
        await tx
          .update(maintenanceTickets)
          .set({
            ...rest,
            ...(assigneeId !== undefined && { assigneeId }),
            status,
            ...(patch.priority && patch.priority !== t.priority && { dueAt: addDays(kigaliDate(t.reportedAt), v.SLA_DAYS[patch.priority]) }),
            undo: undoOf(t, user.userId, this.clock.now()),
            version: bump(maintenanceTickets.version),
          })
          .where(current(maintenanceTickets, t.id, match))
          .returning(),
      );
      await this.work(tx, after);
      await this.audit.record({ action: 'update', entity: 'maintenance', entityId: t.id, entityRef: t.ref, summary: who ? `Assigned ${t.ref} to ${who}` : `Updated ${t.ref}`, ...(status !== t.status && { diff: { status: [t.status, status] } }) });
      return { before: this.out(t), after: this.out(after), assigneeName: who };
    });
  }

  move(user: SessionUser, ref: string, status: 'open' | 'assigned' | 'in-progress' | 'cancelled', match?: number) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const t = await this.openTicket(tx, ref);
      checkVersion(t.version, match);
      if ((status === 'assigned' || status === 'in-progress') && !t.assigneeId) throw new AppError('invalid', status === 'in-progress' ? 'Assign someone before moving to In progress.' : 'Choose who will fix it.');
      const [row] = await tx
        .update(maintenanceTickets)
        // A move right after an assign is one action to the user: keep the older state for undo.
        .set({ status, ...(status === 'open' && { assigneeId: null }), undo: this.justChanged(t, user.userId) ?? undoOf(t, user.userId, this.clock.now()), version: bump(maintenanceTickets.version) })
        .where(eq(maintenanceTickets.id, t.id))
        .returning();
      await this.work(tx, row!);
      await this.audit.record({ action: 'update', entity: 'maintenance', entityId: t.id, entityRef: t.ref, summary: `Moved ${t.ref} to ${status}`, diff: { status: [t.status, status] } });
      return { before: this.out(t), after: this.out(row!) };
    });
  }

  /** Reverses the last assign / move, by the same person, within a minute. */
  undo(user: SessionUser, ref: string) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const t = await this.lock(tx, ref);
      const undo = t.undo as Undo | null;
      if (!undo || undo.byId !== user.userId || this.clock.now().getTime() - Date.parse(undo.at) > UNDO_WINDOW_MS || t.status === 'done') throw new AppError('conflict', 'Nothing to undo.');
      const { estCost, ...previous } = undo.previous;
      const [row] = await tx
        .update(maintenanceTickets)
        .set({ ...previous, estCost: estCost === null ? null : BigInt(estCost), undo: null, version: bump(maintenanceTickets.version) })
        .where(eq(maintenanceTickets.id, t.id))
        .returning();
      await this.work(tx, row!);
      await this.audit.record({ action: 'update', entity: 'maintenance', entityId: t.id, entityRef: t.ref, summary: `Undid the last change to ${t.ref}` });
      return this.out(row!);
    });
  }

  /** Closes with the actual cost. A vendor cost becomes an approved bill; a landlord charge shows on the statement. */
  close(user: SessionUser, ref: string, input: s.In<typeof s.closeSchema>) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const t = await this.openTicket(tx, ref);
      // A work order exists only once the owner's agreement limit, or the owner, has allowed its amount.
      const [order] = await tx.select({ amount: rentalRecords.amount }).from(rentalRecords).where(and(eq(rentalRecords.kind, 'work-orders'), eq(rentalRecords.parentId, t.id)));
      if (needsRequisition(input.cost, input.chargeTo, order?.amount)) {
        const [req] = t.requisitionId ? await tx.select({ status: requisitions.status }).from(requisitions).where(eq(requisitions.id, t.requisitionId)) : [];
        if (!req || !APPROVED.includes(req.status)) throw new AppError('forbidden', `Cost is over the ${fmt(v.MAINTENANCE_LIMIT)} RWF limit. Get the requisition approved first.`);
      }
      const [property] = await tx.select().from(properties).where(eq(properties.id, t.propertyId));
      const [unit] = t.unitId ? await tx.select().from(units).where(eq(units.id, t.unitId)) : [];
      const vendor = input.vendor || t.vendor;
      const today = this.clock.today();
      let billId: string | undefined;
      // A requisition is already paid through operations: no second bill.
      if (input.cost > 0n && vendor && !t.requisitionId) {
        const bill = await this.billsService.createApproved(tx, {
          supplierName: vendor,
          departmentId: DEPT,
          ledgerCode: LEDGER.repairs,
          description: `${t.title} – ${property!.name}${unit ? ` ${unit.label}` : ''}`,
          net: input.cost,
          vat: 0n,
          withholding: 0n,
          billDate: today,
          dueDate: addDays(today, 14),
          sourceType: 'maintenance',
          sourceId: t.id,
        });
        billId = bill.id;
      }
      const [row] = await tx
        .update(maintenanceTickets)
        .set({ status: 'done', resolvedAt: this.clock.now(), cost: input.cost, chargeTo: input.chargeTo, vendor: vendor ?? null, ...(billId && { billId }), undo: null, version: bump(maintenanceTickets.version) })
        .where(eq(maintenanceTickets.id, t.id))
        .returning();
      await this.work(tx, row!);
      const toLandlord = input.chargeTo === 'landlord' && input.cost > 0n;
      await this.audit.record({
        action: 'update',
        entity: 'maintenance',
        entityId: t.id,
        entityRef: t.ref,
        summary: `Closed ${t.ref} · ${fmt(input.cost)} RWF${toLandlord ? " posted to the landlord's statement" : ''}`,
        reason: input.note,
        diff: { status: [t.status, 'done'] },
      });
      const [landlord] = toLandlord ? await tx.select({ id: landlords.id, name: landlords.name, slug: landlords.slug }).from(landlords).where(eq(landlords.id, property!.landlordId)) : [];
      return { ticket: this.out(row!), landlord, period: today.slice(0, 7) };
    });
  }

  requestApproval(user: SessionUser, ref: string) {
    assertCan(user, 'requisitions', 'create', { department: DEPT });
    return this.tx.withTx(async (tx) => {
      const t = await this.lock(tx, ref);
      if (t.requisitionId) throw new AppError('conflict', 'An approval request already exists for this ticket.');
      if (!t.estCost) throw new AppError('invalid', 'Add a cost estimate first.');
      const [property] = await tx.select({ name: properties.name }).from(properties).where(eq(properties.id, t.propertyId));
      const req = await this.requisitionsService.raise(tx, user, {
        title: `${t.title} – ${property!.name}`,
        purpose: `Repair for maintenance ticket ${t.ref}.`,
        departmentId: DEPT,
        category: LEDGER.repairs,
        payee: t.vendor ?? 'Vendor to confirm',
        link: { type: 'maintenance', id: t.id },
        neededBy: t.dueAt ?? addDays(this.clock.today(), 7),
        description: t.title,
        amount: t.estCost,
      });
      await tx.update(maintenanceTickets).set({ requisitionId: req.id, version: bump(maintenanceTickets.version) }).where(eq(maintenanceTickets.id, t.id));
      return { ref: req.ref, route: req.route };
    });
  }
}
