/** Tenants, leases, rent charges and receipts, arrears, reminders and the S08 overview. */
import { linkParty } from '../parties/link.js';
import { Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, isNull, lte, notInArray, sql, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { journalEntries, journalLines, ledgerAccounts, transactions } from '../database/schema/finance.js';
import { users } from '../database/schema/identity.js';
import { leases, maintenanceTickets, rentInvoices, rentPayments, tenants, units, units as units_, properties } from '../database/schema/real-estate.js';
import { addDays, addMonths, at, lastPeriods, periodEnd, periodOf } from '../domain/dates.js';
import { rentSchedule } from '../domain/rules.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { blindIndex, encrypt } from '../shared/auth/secrets.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { csv } from '../shared/pagination.js';
import { SearchService } from '../shared/search/search.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { ConfigService } from '@nestjs/config';
import type { Env } from '../config/env.js';
import { BookRepository, found, type Book } from './book.repository.js';
import { checkVersion } from '../finance/finance.shared.js';
import { keyset, like } from './keyset.js';
import { collections, list, occupancyByType, paidDay, rows, standing } from './queries.js';
import { activity, assertRe, bump, byKey, DEPT, payAccount, searchable } from './common.js';
import type * as s from './real-estate.schemas.js';
import * as v from './views.js';

const UNDO_WINDOW_MS = 60_000;
const fmt = (n: bigint) => n.toLocaleString('en-US');
const PRIORITY = { urgent: 0, high: 1, medium: 2, low: 3 } as const;

export function leaseTermsError(start: string, today: string): string | undefined {
  return start < addDays(today, -90) ? "Start date can't be more than 90 days in the past." : undefined;
}

/** Extras, escalation, currency and the rest follow a renewal; the signed document and escalation history do not. */
function carried(terms: unknown) {
  if (!terms) return undefined;
  const { documentId: _, escalatedOn: _e, ...rest } = terms as Record<string, unknown>;
  return rest as s.In<typeof s.createLeaseSchema>['terms'];
}

@Injectable()
export class LeasesService {
  constructor(
    private readonly tx: TxService,
    private readonly books: BookRepository,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly search: SearchService,
    private readonly numbering: NumberingService,
    private readonly ledger: LedgerService,
    private readonly outbox: OutboxService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  /** The records behind some leases (those listed, or a single one). */
  private read<T>(leaseIds: string[], fn: (tx: Tx, book: Book, asOf: string) => T | Promise<T>, tx: Tx) {
    return this.books.load(tx, { leaseIds }).then((book) => fn(tx, book, this.clock.today()));
  }

  private async lockLease(tx: Tx, where: { ref: string } | { id: string }) {
    const [lease] = await tx.select().from(leases).where('ref' in where ? byKey(leases, where.ref) : eq(leases.id, where.id)).for('update');
    if (!lease) throw new AppError('not-found', 'Lease not found.');
    return lease;
  }

  private async where(tx: Tx, unitId: string) {
    const [row] = await tx.select({ unit: units.label, property: properties.name }).from(units).innerJoin(properties, eq(properties.id, units.propertyId)).where(eq(units.id, unitId));
    return row!;
  }

  // ───── tenants ─────

  createTenant(user: SessionUser, input: s.In<typeof s.createTenantSchema>) {
    assertRe(user, 'create');
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const key = this.config.get('PII_KEY', { infer: true });
      const id = uuidv7();
      const slug = `${v.uniqueSlug(input.name, [])}-${id.slice(-6)}`;
      const { phone, idNumber, ...rest } = input;
      const partyId = await linkParty(tx, key, { name: input.name, kind: input.kind, phone, email: input.email, tin: input.tin, nationalId: idNumber, role: 'tenant' });
      const [row] = await tx
        .insert(tenants)
        .values({
          ...rest,
          id,
          companyId,
          createdBy: user.userId,
          slug,
          partyId,
          ...(phone && { phoneEnc: encrypt(key, phone), phoneBidx: blindIndex(key, phone.replaceAll(' ', '')) }),
          ...(idNumber && { idNumberEnc: encrypt(key, idNumber), idNumberBidx: blindIndex(key, idNumber.replaceAll(' ', '')) }),
        })
        .returning();
      await this.audit.record({ action: 'create', entity: 'tenant', entityId: id, entityRef: input.name, summary: `Added tenant ${input.name}` });
      // PII stays out of the search index.
      await searchable(this.search, tx, 'tenant', id, input.name, `/real-estate/tenants/${slug}`);
      return this.books.tenant(row!, true);
    });
  }

  tenantDetail(slug: string) {
    return this.tx.withTx(async (tx) => {
      const tenant = found((await this.books.tenants(tx, { slug }, true))[0], 'Tenant');
      const ids = (await tx.select({ id: leases.id }).from(leases).where(eq(leases.tenantId, tenant.id))).map((l) => l.id);
      return this.read(
        ids,
        async (tx, book, asOf) => {
          const mine = [...book.leases].sort((a, b) => b.start.localeCompare(a.start));
          return {
            tenant,
            leases: mine.map((lease) => {
              const unit = book.units.find((u) => u.id === lease.unitId);
              return {
                lease,
                unit,
                property: book.properties.find((p) => p.id === unit?.propertyId),
                arrears: v.leaseArrears(book, lease.id, asOf),
                deposit: v.depositHeld(book, lease.id, asOf),
                refund: v.depositRefund(book, lease.id, asOf),
                ...v.tenancyStatus(book, lease, asOf),
              };
            }),
            receipts: v.receipts(book),
            activity: await activity(tx, [tenant.id, ...ids]),
          };
        },
        tx,
      );
    });
  }

  private needle(q: string) {
    // Phones are encrypted: only a full number matches.
    const digits = q.replace(/\D/g, '');
    const phone = digits.length >= 9 ? blindIndex(this.config.get('PII_KEY', { infer: true }), `+250${digits.slice(-9)}`) : undefined;
    const text = like(q);
    return sql`(tenant_name ilike ${text} or unit_label ilike ${text} or property_name ilike ${text} or ref ilike ${text}${phone ? sql` or phone_bidx = ${phone}` : sql``})`;
  }

  /** Parties and records of the given leases, in the given order. */
  private async parties(tx: Tx, ids: string[]) {
    const book = await this.books.load(tx, { leaseIds: ids });
    const people = await this.books.tenants(tx, { ids: book.leases.map((l) => l.tenantId) });
    return ids.map((id) => {
      const lease = book.leases.find((l) => l.id === id)!;
      const unit = book.units.find((u) => u.id === lease.unitId)!;
      return { lease, unit, property: book.properties.find((p) => p.id === unit.propertyId)!, tenant: people.find((t) => t.id === lease.tenantId)! };
    });
  }

  tenancies(query: s.In<typeof s.tenanciesQuery>) {
    return this.tx.withTx(async (tx) => {
      const cte = standing(this.clock.today());
      const running = sql`status not in ('ended', 'upcoming')`;
      const tabs = {
        all: sql`true`,
        active: running,
        overdue: sql`status in ('overdue', 'partial')`,
        ending: sql`status in ('ending', 'notice')`,
        upcoming: sql`status = 'upcoming'`,
        ended: sql`status = 'ended'`,
      };
      const scope = sql`lease_status <> 'draft'${query.propertyId ? sql` and property_id = ${query.propertyId}` : sql``}${query.status ? sql` and status = ${query.status}` : sql``}`;
      const slugs = csv(query.property);
      const base = sql`${scope}${slugs ? sql` and property_slug in (${list(slugs)})` : sql``}${query.q ? sql` and ${this.needle(query.q)}` : sql``}`;
      const where = sql`${base} and ${tabs[query.tab]}`;
      const k = keyset(
        query,
        {
          // Running leases soonest first, ended ones last.
          period: sql`(case when status = 'ended' then '1' else '0' end || end_date::text)`,
          tenant: sql`tenant_name`,
          unit: sql`(property_name || ' ' || unit_label)`,
          rent: sql`rent`,
          owed: sql`owed`,
          status: sql`status`,
        },
        'period',
        sql`id`,
      );
      const found = await rows<{ id: string; key: string; status: string; owed: string; overdue: string; days_late: number; deposit: string }>(
        tx,
        sql`${cte} select id, ${k.key} as key, status, owed, overdue, days_late, deposit from standing
          where ${where}${k.after ? sql` and ${k.after}` : sql``} order by ${sql.join(k.orderBy, sql`, `)} limit ${query.limit + 1}`,
      );
      const page = k.page(found, query.limit);
      const items = (await this.parties(tx, page.items.map((r) => r.id))).map((p, i) => {
        const r = page.items[i]!;
        return { ...p, deposit: BigInt(r.deposit), status: r.status, owed: BigInt(r.owed), overdue: BigInt(r.overdue), daysLate: Number(r.days_late) };
      });
      // Counts and the summary come with the first page only.
      if (query.cursor) return { items, nextCursor: page.nextCursor };
      const counted = sql.join(Object.entries(tabs).map(([name, f]) => sql`count(*) filter (where ${f}) as ${sql.identifier(name)}`), sql`, `);
      const [counts] = await rows<Record<string, string>>(tx, sql`${cte} select ${counted} from standing where ${base}`);
      const [sum] = await rows<Record<string, string>>(
        tx,
        sql`${cte} select count(*) as leases,
            count(*) filter (where ${running}) as running,
            count(*) filter (where ${tabs.upcoming}) as upcoming,
            count(*) filter (where ${tabs.overdue}) as overdue_count,
            coalesce(sum(overdue) filter (where ${tabs.overdue}), 0) as overdue_amount,
            count(*) filter (where ${tabs.ending}) as ending,
            count(*) filter (where status = 'notice') as notice,
            coalesce(sum(deposit) filter (where ${running}), 0) as deposit
          from standing where ${scope}`,
      );
      const names = await rows<{ slug: string; name: string }>(tx, sql`${cte} select distinct property_slug as slug, property_name as name from standing where ${scope} order by name`);
      return {
        items,
        nextCursor: page.nextCursor,
        total: Number(counts![query.tab]),
        counts: Object.fromEntries(Object.entries(counts!).map(([name, n]) => [name, Number(n)])),
        summary: {
          leases: Number(sum!.leases),
          running: Number(sum!.running),
          upcoming: Number(sum!.upcoming),
          overdue: { count: Number(sum!.overdue_count), amount: BigInt(sum!.overdue_amount!) },
          ending: Number(sum!.ending),
          notice: Number(sum!.notice),
          deposit: BigInt(sum!.deposit!),
          properties: names,
        },
      };
    });
  }

  // ───── leases ─────

  private async expiringWith(tx: Tx, days: number) {
    const asOf = this.clock.today();
    const found = await tx
      .select({ id: leases.id })
      .from(leases)
      .where(and(eq(leases.status, 'active'), lte(leases.start, asOf), gte(leases.end, asOf), lte(leases.end, addDays(asOf, days))))
      .orderBy(leases.end, leases.id);
    return this.parties(tx, found.map((l) => l.id));
  }

  expiring(days: number) {
    return this.tx.withTx((tx) => this.expiringWith(tx, days));
  }

  setupOptions() {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const free = await tx
        .select({ id: units.id })
        .from(units)
        .innerJoin(properties, eq(properties.id, units.propertyId))
        .where(
          and(
            isNull(units.deletedAt),
            isNull(units.hold),
            eq(properties.status, 'active'),
            sql`not exists (select 1 from real_estate.leases l where l.unit_id = ${units.id} and l.status = 'active' and l."end" >= ${asOf}::date)`,
          ),
        )
        .orderBy(properties.name, units.label);
      const master = await this.books.master(tx);
      const unitRows = free.length ? await tx.select().from(units).where(inArray(units.id, free.map((u) => u.id))) : [];
      const vacant = free.map(({ id }) => {
        const { companyId: _, ...unit } = unitRows.find((u) => u.id === id)!;
        const property = master.properties.find((p) => p.id === unit.propertyId)!;
        return { unit, property, landlord: master.landlords.find((l) => l.id === property.landlordId), commissionBps: v.rateFor(master, property, periodOf(asOf)) };
      });
      const current = await tx
        .select({ lease: leases, label: units.label })
        .from(leases)
        .innerJoin(units, eq(units.id, leases.unitId))
        .where(and(eq(leases.status, 'active'), lte(leases.start, asOf), gte(leases.end, asOf)));
      // shortcut: every tenant, this is a picker; add a search endpoint past a few thousand tenants.
      const tenantList = (await this.books.tenants(tx)).map((tenant) => {
        const mine = current.find((c) => c.lease.tenantId === tenant.id);
        const { companyId: _, ...activeLease } = mine?.lease ?? ({} as typeof leases.$inferSelect);
        return { tenant, activeLease: mine && activeLease, unitLabel: mine?.label };
      });
      return { units: vacant, tenants: tenantList };
    });
  }

  payable(query: s.In<typeof s.listQuery>) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const cte = standing(asOf);
      const where = sql`lease_status = 'active' and end_date >= ${asOf}::date and property_status = 'active'${query.q ? sql` and ${this.needle(query.q)}` : sql``}`;
      const k = keyset(query, { owed: sql`owed`, ref: sql`ref`, tenant: sql`tenant_name` }, '-owed', sql`id`);
      const found = await rows<{ id: string; key: string; owed: string }>(
        tx,
        sql`${cte} select id, ${k.key} as key, owed from standing where ${where}${k.after ? sql` and ${k.after}` : sql``} order by ${sql.join(k.orderBy, sql`, `)} limit ${query.limit + 1}`,
      );
      const page = k.page(found, query.limit);
      const items = (await this.parties(tx, page.items.map((r) => r.id))).map((p, i) => ({ ...p, owed: BigInt(page.items[i]!.owed) }));
      if (query.cursor) return { items, nextCursor: page.nextCursor };
      const [{ total } = { total: '0' }] = await rows<{ total: string }>(tx, sql`${cte} select count(*) as total from standing where ${where}`);
      return { items, nextCursor: page.nextCursor, total: Number(total) };
    });
  }

  get(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [{ id } = { id: undefined }] = await tx.select({ id: leases.id }).from(leases).where(eq(leases.ref, ref));
      if (!id) throw new AppError('not-found', 'Lease not found.');
      const book = await this.books.load(tx, { leaseIds: [id] });
      const asOf = this.clock.today();
      const lease = book.leases[0]!;
      const unit = book.units.find((u) => u.id === lease.unitId)!;
      const property = book.properties.find((p) => p.id === unit.propertyId)!;
      return {
        lease,
        unit,
        property,
        tenant: (await this.books.tenants(tx, { ids: [lease.tenantId] }))[0],
        landlord: book.landlords.find((l) => l.id === property.landlordId),
        schedule: [...book.invoices]
          .sort((a, b) => a.dueDate.localeCompare(b.dueDate) || (a.kind === 'deposit' ? -1 : 1))
          .map((invoice) => ({ invoice, ...v.invoiceBalance(book, invoice, asOf) })),
        arrears: v.leaseArrears(book, id, asOf),
        receipts: v.receipts(book),
      };
    });
  }

  create(user: SessionUser, input: s.In<typeof s.createLeaseSchema>) {
    assertRe(user, 'create');
    return this.tx.withTx((tx) => this.insertLease(tx, user, input));
  }

  /** An existing tenancy (import, seed): may have started long ago; only charges from this month on are raised. */
  importLease(user: SessionUser, input: s.In<typeof s.createLeaseSchema> & { end?: string }) {
    assertRe(user, 'create');
    return this.tx.withTx((tx) => this.insertLease(tx, user, input, true));
  }

  private async insertLease(tx: Tx, user: SessionUser, input: s.In<typeof s.createLeaseSchema> & { renewalOfId?: string; end?: string }, existing = false, draft = false) {
    const { companyId } = CompanyContext.require();
    // The unit row lock serialises two lettings of the same unit.
    const [unit] = await tx.select().from(units).where(and(eq(units.id, input.unitId), isNull(units.deletedAt))).for('update');
    if (!unit) throw new AppError('not-found', 'Unit not found.');
    const [tenant] = await tx.select({ id: tenants.id, name: tenants.name }).from(tenants).where(eq(tenants.id, input.tenantId));
    if (!tenant) throw new AppError('not-found', 'Tenant not found.');
    const bad = existing ? undefined : leaseTermsError(input.start, this.clock.today());
    if (bad) throw new AppError('invalid', bad);
    const end = input.end ?? addDays(addMonths(input.start, input.months), -1);
    const [clash] = await tx.select({ ref: leases.ref }).from(leases).where(and(eq(leases.unitId, unit.id), inArray(leases.status, ['active', 'draft']), lte(leases.start, end), gte(leases.end, input.start))).limit(1);
    if (clash) throw new AppError('conflict', `${unit.label} was just leased by someone else (${clash.ref}). Pick another unit.`);
    if (unit.hold === 'maintenance') throw new AppError('conflict', `${unit.label} is under maintenance. Take it off hold first.`);

    const { months: _m, end: _e, ...terms } = input;
    // History of an existing tenancy was settled outside this system.
    const from = existing ? `${periodOf(this.clock.today())}-01` : input.start;
    const ref = await this.numbering.next(tx, companyId, 'lease');
    const [lease] = await tx.insert(leases).values({ ...terms, companyId, createdBy: user.userId, ref, end, status: draft ? 'draft' : 'active' }).returning();

    const invoices = draft ? [] : await this.charge(tx, user, lease!, from);

    await this.audit.record({ action: 'create', entity: 'lease', entityId: lease!.id, entityRef: ref, summary: `Created lease ${ref} for ${tenant.name} · ${unit.label}` });
    await searchable(this.search, tx, 'lease', lease!.id, `${ref} · ${tenant.name}`, `/real-estate/leases/${ref}`, unit.label);
    const { companyId: _, ...out } = lease!;
    return { lease: out, schedule: invoices.filter((i) => i.kind === 'rent').map(({ companyId: _c, ...i }) => i) };
  }

  /** The rent and deposit charges of a lease, from `from` on. */
  private async charge(tx: Tx, user: SessionUser, lease: typeof leases.$inferSelect, from: string) {
    const { companyId } = CompanyContext.require();
    const { start, end } = lease;
    const extras = BigInt((lease.terms as { extras?: { monthly: number }[] } | null)?.extras?.reduce((n, e) => n + e.monthly, 0) ?? 0);
    const schedule = rentSchedule({ start, end, rent: Number(lease.rent + (lease.serviceCharge ?? 0n) + extras), frequency: lease.frequency, dueDay: lease.dueDay });
    const charges = [
      ...(lease.deposit > 0n && start >= from ? [{ period: periodOf(start), amount: lease.deposit, dueDate: start, kind: 'deposit' as const }] : []),
      ...schedule.filter((r) => r.dueDate >= from || start >= from).map((r) => ({ period: r.period, amount: BigInt(r.amount), dueDate: r.dueDate < start ? start : r.dueDate, kind: 'rent' as const })),
    ];
    const rows = [];
    for (const c of charges) rows.push({ ...c, companyId, createdBy: user.userId, leaseId: lease.id, ref: await this.numbering.next(tx, companyId, 'rent-invoice') });
    return rows.length ? await tx.insert(rentInvoices).values(rows).returning() : [];
  }

  createDraft(user: SessionUser, input: s.In<typeof s.createLeaseSchema>) {
    assertRe(user, 'create');
    return this.tx.withTx((tx) => this.insertLease(tx, user, input, false, true));
  }

  /** A signed draft goes live and raises its charges. */
  activate(user: SessionUser, leaseId: string) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const lease = await this.lockLease(tx, { id: leaseId });
      if (lease.status !== 'draft') throw new AppError('conflict', 'Only a draft lease can be activated.');
      const [row] = await tx.update(leases).set({ status: 'active', version: bump(leases.version) }).where(eq(leases.id, lease.id)).returning();
      await this.charge(tx, user, row!, lease.start);
      await this.audit.record({ action: 'update', entity: 'lease', entityId: lease.id, entityRef: lease.ref, summary: `Activated lease ${lease.ref}` });
      return row!;
    });
  }

  renew(user: SessionUser, ref: string, input: s.In<typeof s.renewSchema>) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const old = await this.lockLease(tx, { ref });
      if (old.notice) throw new AppError('conflict', 'Notice has been given on this lease. Withdraw it before renewing.');
      const [renewed] = await tx.select({ id: leases.id }).from(leases).where(and(eq(leases.renewalOfId, old.id), eq(leases.status, 'active'))).limit(1);
      if (renewed) throw new AppError('conflict', 'This lease was already renewed.');
      if (old.status !== 'active' || old.end < this.clock.today()) throw new AppError('conflict', 'This lease has ended. Create a new lease instead.');
      const { lease } = await this.insertLease(tx, user, {
        unitId: old.unitId,
        tenantId: old.tenantId,
        start: addDays(old.end, 1),
        months: input.months,
        rent: input.rent,
        frequency: old.frequency,
        dueDay: input.dueDay ?? old.dueDay,
        deposit: 0n,
        serviceCharge: old.serviceCharge ?? undefined,
        lateFee: (old.lateFee as { bps: number; afterDays: number } | null) ?? undefined,
        renewalOfId: old.id,
        terms: carried(old.terms),
      });
      await this.audit.record({ action: 'update', entity: 'lease', entityId: old.id, entityRef: old.ref, summary: `Renewed ${old.ref} as ${lease.ref} until ${lease.end}` });
      return lease;
    });
  }

  /** Notice / end of lease: unpaid rent after the move-out month is cancelled. A future move-out leaves it running. */
  end(user: SessionUser, ref: string, input: s.In<typeof s.endSchema>, match?: number) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const lease = await this.lockLease(tx, { ref });
      checkVersion(lease.version, match);
      const today = this.clock.today();
      if (lease.status !== 'active' || lease.end < today) throw new AppError('conflict', 'This lease has already ended.');
      if (input.moveOut < lease.start) throw new AppError('invalid', "Move-out can't be before the lease starts.");
      if (input.moveOut > lease.end) throw new AppError('invalid', `Move-out can't be after the lease end (${lease.end}).`);
      if (input.moveOut < addDays(today, -30)) throw new AppError('invalid', "Move-out can't be more than 30 days ago.");
      const ended = input.moveOut <= today;
      const [row] = await tx
        .update(leases)
        .set({ end: input.moveOut, notice: { givenOn: today, moveOut: input.moveOut, reason: input.reason, by: input.by }, ...(ended && { status: 'ended' as const }), version: bump(leases.version) })
        .where(eq(leases.id, lease.id))
        .returning();
      const cancelled = await tx
        .update(rentInvoices)
        .set({ cancelledAt: this.clock.now() })
        .where(
          and(
            eq(rentInvoices.leaseId, lease.id),
            eq(rentInvoices.kind, 'rent'),
            isNull(rentInvoices.cancelledAt),
            sql`${rentInvoices.period} > ${periodOf(input.moveOut)}`,
            sql`not exists (select 1 from real_estate.rent_payments p where p.rent_invoice_id = ${rentInvoices.id} and p.reversed_at is null)`,
          ),
        )
        .returning({ id: rentInvoices.id });
      await this.audit.record({
        action: 'update',
        entity: 'lease',
        entityId: lease.id,
        entityRef: lease.ref,
        summary: ended ? `Ended lease ${lease.ref} on ${input.moveOut}: ${input.reason}` : `Notice given on ${lease.ref}, move-out ${input.moveOut}`,
        diff: { end: [lease.end, input.moveOut] },
      });
      const { companyId: _, ...out } = row!;
      return { lease: out, ended, cancelledCharges: cancelled.length };
    });
  }

  // ───── rent money ─────

  /** Records money against what the lease owes now (oldest first): one receipt ref, one transaction per ledger code. */
  pay(user: SessionUser, ref: string, input: s.In<typeof s.paymentSchema>) {
    assertRe(user, 'create');
    const today = this.clock.today();
    const date = input.date ?? today;
    if (date > today) throw new AppError('invalid', "Date can't be in the future.");
    if ((input.method === 'bank' || input.method === 'card') && !input.reference) throw new AppError('invalid', 'Enter the bank or card reference.');
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const lease = await this.lockLease(tx, { ref });
      const book = await this.books.load(tx, { leaseIds: [lease.id] });
      const unit = book.units.find((u) => u.id === lease.unitId)!;
      const [tenant] = await tx.select({ name: tenants.name }).from(tenants).where(eq(tenants.id, lease.tenantId));
      // A mobile money transaction is booked once: a confirmed prompt is already recorded by its payment intent.
      if (input.reference && (input.method === 'momo' || input.method === 'airtel')) {
        const booked = await tx
          .select({ id: rentPayments.id, ref: rentPayments.ref, rentInvoiceId: rentPayments.rentInvoiceId, amount: rentPayments.amount })
          .from(rentPayments)
          .where(and(eq(rentPayments.leaseId, lease.id), eq(rentPayments.method, input.method), eq(rentPayments.reference, input.reference), isNull(rentPayments.reversedAt)));
        if (booked.length) {
          return {
            receiptRef: booked[0]!.ref,
            amount: v.sumOf(booked, (p) => p.amount),
            payments: booked.map(({ ref: _, ...p }) => p),
            transactions: [] as string[],
            balanceAfter: v.sumOf(v.leaseOpenItems(book, lease.id, today), (i) => i.balance),
          };
        }
      }
      const items = v.leaseOpenItems(book, lease.id, today);
      const owed = v.sumOf(items, (i) => i.balance);
      if (!owed) throw new AppError('conflict', `Nothing is due on ${unit.label} right now.`);
      if (input.amount > owed) throw new AppError('invalid', `Amount can't be more than the ${fmt(owed)} RWF owed.`);

      const receiptRef = await this.numbering.next(tx, companyId, 'rent-payment');
      const accountId = await payAccount(tx, input.method, input.accountId);
      const lines = v.allocate(items, input.amount).map((l) => ({ ...l, id: uuidv7() }));
      const paidAt = date === today ? this.clock.now() : new Date(at(date, '12:00'));
      const parts = [
        { code: LEDGER.rent, what: 'Rent', lines: lines.filter((l) => l.item.kind !== 'deposit' && !v.RECHARGES.includes(l.item.kind)) },
        { code: LEDGER.otherIncome, what: 'Charges', lines: lines.filter((l) => v.RECHARGES.includes(l.item.kind)) },
        { code: LEDGER.deposits, what: 'Deposit', lines: lines.filter((l) => l.item.kind === 'deposit') },
      ].filter((p) => p.lines.length);
      const moved: string[] = [];
      for (const part of parts) {
        const { transactionId, ref: txRef } = await this.ledger.moveMoney(tx, {
          accountId,
          amount: v.sumOf(part.lines, (l) => l.amount),
          direction: 'in',
          ledgerCode: part.code,
          departmentId: DEPT,
          date,
          memo: `${part.what} ${receiptRef} – ${unit.label}`,
          source: { type: 'rent-payment', id: lines[0]!.id, ref: receiptRef },
          counterparty: tenant!.name,
          reference: input.reference || receiptRef,
          method: input.method,
        });
        moved.push(txRef);
        await tx.insert(rentPayments).values(
          part.lines.map((l) => ({
            id: l.id,
            companyId,
            createdBy: user.userId,
            ref: receiptRef,
            leaseId: lease.id,
            rentInvoiceId: l.item.id,
            amount: l.amount,
            method: input.method,
            paidAt,
            reference: input.reference,
            transactionId,
            payerPhone: input.payerPhone,
            note: input.note,
          })),
        );
      }
      await this.audit.record({ action: 'create', entity: 'rent-payment', entityId: lines[0]!.id, entityRef: receiptRef, summary: `Recorded ${fmt(input.amount)} RWF from ${tenant!.name} for ${unit.label}` });
      return {
        receiptRef,
        amount: input.amount,
        payments: lines.map((l) => ({ id: l.id, rentInvoiceId: l.item.id, amount: l.amount })),
        transactions: moved,
        balanceAfter: owed - input.amount,
      };
    });
  }

  /** Undo within a minute by the recorder, later a Finance reversal. Reversing entries; nothing is deleted. */
  reverse(user: SessionUser, ref: string, reason?: string) {
    return this.tx.withTx(async (tx) => {
      const [first] = await tx.select().from(rentPayments).where(and(eq(rentPayments.ref, ref), isNull(rentPayments.reversedAt))).limit(1);
      if (!first) throw new AppError('not-found', 'Payment not found.');
      const recent = this.clock.now().getTime() - first.createdAt.getTime() < UNDO_WINDOW_MS && first.createdBy === user.userId;
      if (recent) assertRe(user, 'create');
      else assertCan(user, 'transactions', 'approve');
      await this.lockLease(tx, { id: first.leaseId });
      const lines = await tx
        .update(rentPayments)
        .set({ reversedAt: this.clock.now(), reverseReason: reason ?? (recent ? 'Undone' : null), version: bump(rentPayments.version) })
        .where(and(eq(rentPayments.ref, ref), isNull(rentPayments.reversedAt)))
        .returning({ transactionId: rentPayments.transactionId });
      if (!lines.length) throw new AppError('conflict', 'This was already reversed.');
      const txIds = [...new Set(lines.flatMap((l) => l.transactionId ?? []))];
      const entries = txIds.length ? await tx.select({ entryId: transactions.journalEntryId }).from(transactions).where(inArray(transactions.id, txIds)) : [];
      for (const { entryId } of entries) if (entryId) await this.ledger.reverse(tx, entryId, reason ?? `Receipt ${ref} reversed`);
      await this.audit.record({ action: 'delete', entity: 'rent-payment', entityId: first.id, entityRef: ref, summary: recent ? `Undid payment ${ref}` : `Reversed payment ${ref}${reason ? `: ${reason}` : ''}`, reason });
    });
  }

  receipt(ref: string) {
    return this.tx.withTx(async (tx) => {
      const ids = await tx.selectDistinct({ id: rentPayments.leaseId }).from(rentPayments).where(and(eq(rentPayments.ref, ref), isNull(rentPayments.reversedAt)));
      if (!ids.length) throw new AppError('not-found', 'Payment not found.');
      return this.read(ids.map((r) => r.id), async (tx, book, asOf) => {
        const lines = book.payments.filter((p) => p.ref === ref);
        const first = found(lines[0], 'Payment');
        const lease = book.leases.find((l) => l.id === first.leaseId)!;
        const unit = book.units.find((u) => u.id === lease.unitId)!;
        const property = book.properties.find((p) => p.id === unit.propertyId)!;
        return {
          ref,
          lines: lines.map((l) => {
            const invoice = book.invoices.find((i) => i.id === l.rentInvoiceId);
            return { ...l, kind: invoice?.kind, period: invoice?.period };
          }),
          total: v.sumOf(lines, (l) => l.amount),
          paidAt: first.paidAt,
          method: first.method,
          reference: first.reference,
          payerPhone: first.payerPhone,
          note: first.note,
          lease,
          unit,
          property,
          landlord: book.landlords.find((l) => l.id === property.landlordId),
          tenant: (await this.books.tenants(tx, { ids: [lease.tenantId] }))[0],
          balanceAfter: v.leaseArrears(book, lease.id, asOf).owedNow,
        };
      }, tx);
    });
  }

  receipts(query: s.In<typeof s.receiptsQuery>) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const cte = sql`with receipts as (
        select p.ref, max(p.paid_at) as paid_at, ${paidDay('max(p.paid_at)')} as paid_on, sum(p.amount) as amount,
          min(p.method::text) as method, min(p.reference) as reference, p.lease_id, l.ref as lease_ref, l.tenant_id,
          u.id as unit_id, u.label as unit_label, pr.id as property_id, pr.slug as property_slug, pr.name as property_name, t.name as tenant_name,
          array_remove(array_agg(distinct i.period), null) as periods, (array_agg(p.created_by))[1] as created_by,
          (array_agg(p.id order by p.id))[1] as id
        from real_estate.rent_payments p
        join real_estate.leases l on l.id = p.lease_id
        join real_estate.units u on u.id = l.unit_id and u.deleted_at is null
        join real_estate.properties pr on pr.id = u.property_id
        join real_estate.tenants t on t.id = l.tenant_id
        left join real_estate.rent_invoices i on i.id = p.rent_invoice_id and i.cancelled_at is null
        where p.reversed_at is null
        group by p.ref, p.lease_id, l.ref, l.tenant_id, u.id, pr.id, t.name
      )`;
      const methods = csv(query.method);
      const slugs = csv(query.property);
      const text = query.q ? like(query.q) : undefined;
      const filters = [
        sql`true`,
        query.from && sql`paid_on >= ${query.from}::date`,
        query.to && sql`paid_on <= ${query.to}::date`,
        query.month && sql`to_char(paid_on, 'YYYY-MM') = ${query.month}`,
        query.propertyId && sql`property_id = ${query.propertyId}`,
        methods && sql`method in (${list(methods)})`,
        slugs && sql`property_slug in (${list(slugs)})`,
        text && sql`(ref ilike ${text} or tenant_name ilike ${text} or unit_label ilike ${text} or property_name ilike ${text} or reference ilike ${text})`,
      ].filter((f) => !!f) as SQL[];
      const where = sql.join(filters, sql` and `);
      const k = keyset(query, { paidAt: sql`paid_at`, ref: sql`ref`, tenant: sql`tenant_name`, amount: sql`amount`, method: sql`method`, reference: sql`reference` }, '-paidAt', sql`id`);
      const found = await rows<Record<string, unknown> & { id: string; key: string }>(
        tx,
        sql`${cte} select *, ${k.key} as key from receipts where ${where}${k.after ? sql` and ${k.after}` : sql``} order by ${sql.join(k.orderBy, sql`, `)} limit ${query.limit + 1}`,
      );
      const page = k.page(found, query.limit);
      const leaseIds = [...new Set(page.items.map((r) => r.lease_id as string))];
      const book = await this.books.load(tx, { leaseIds });
      const tenantList = await this.books.tenants(tx, { ids: book.leases.map((l) => l.tenantId) });
      const grouped = v.receipts(book);
      const items = page.items.map((row) => {
        const r = grouped.find((x) => x.ref === row.ref && x.leaseId === row.lease_id)!;
        return { ...r, tenant: tenantList.find((t) => t.id === r.tenantId)!, property: book.properties.find((p) => p.id === r.propertyId)! };
      });
      if (query.cursor) return { items, nextCursor: page.nextCursor };
      const month = query.month ?? periodOf(asOf);
      const [totals] = await rows<{ total: string; count: string }>(tx, sql`${cte} select coalesce(sum(amount), 0) as total, count(*) as count from receipts where ${where}`);
      const [monthly] = await rows<{ count: string; amount: string; all_count: string }>(
        tx,
        sql`${cte} select count(*) filter (where to_char(paid_on, 'YYYY-MM') = ${month}) as count,
          coalesce(sum(amount) filter (where to_char(paid_on, 'YYYY-MM') = ${month}), 0) as amount, count(*) as all_count from receipts`,
      );
      const names = await rows<{ slug: string; name: string }>(tx, sql`${cte} select distinct property_slug as slug, property_name as name from receipts order by name`);
      return {
        items,
        nextCursor: page.nextCursor,
        total: Number(totals!.count),
        summary: { month: { count: Number(monthly!.count), amount: BigInt(monthly!.amount) }, total: BigInt(totals!.total), receipts: Number(monthly!.all_count), properties: names },
      };
    });
  }

  /** Leases with rent past due, worst first. */
  private async arrearsRows(tx: Tx, filters: { propertyId?: string; bucket?: string; q?: string; property?: string }, page?: { sort?: string; cursor?: string; limit: number }) {
    const asOf = this.clock.today();
    const cte = standing(asOf);
    const bucket = filters.bucket === '1-15' ? sql` and days_late <= 15` : filters.bucket === '16-30' ? sql` and days_late between 16 and 30` : filters.bucket === '30+' ? sql` and days_late > 30` : sql``;
    const picked = csv(filters.property);
    const base = sql`overdue > 0${filters.propertyId ? sql` and property_id = ${filters.propertyId}` : sql``}${filters.q ? sql` and ${this.needle(filters.q)}` : sql``}`;
    const inProperty = picked ? sql` and property_id::text in (${list(picked)})` : sql``;
    const where = sql`${base}${inProperty}${bucket}`;
    const k = keyset(page ?? {}, { daysLate: sql`(days_late::numeric * 1000000000000000 + overdue)`, balance: sql`overdue`, tenant: sql`tenant_name` }, '-daysLate', sql`id`);
    const found = await rows<{ id: string; key: string; overdue: string; days_late: number; partial: boolean; last_paid_on: string | null }>(
      tx,
      sql`${cte} select id, ${k.key} as key, overdue, days_late, partial,
          (select max(${paidDay('p.paid_at')})::text from real_estate.rent_payments p where p.lease_id = standing.id and p.reversed_at is null) as last_paid_on
        from standing where ${where}${page && k.after ? sql` and ${k.after}` : sql``} order by ${sql.join(k.orderBy, sql`, `)}${page ? sql` limit ${page.limit + 1}` : sql``}`,
    );
    const shown = page ? k.page(found, page.limit) : { items: found, nextCursor: null };
    const parties = await this.parties(tx, shown.items.map((r) => r.id));
    const items = parties.map(({ lease, unit, property, tenant }, i) => {
      const r = shown.items[i]!;
      const daysLate = Number(r.days_late);
      return {
        leaseId: lease.id,
        leaseRef: lease.ref,
        tenantId: lease.tenantId,
        unit,
        propertyId: unit.propertyId,
        rent: lease.rent,
        balance: BigInt(r.overdue),
        partial: r.partial,
        daysLate,
        bucket: v.agingBucket(daysLate),
        lastPaidOn: r.last_paid_on,
        lastReminderAt: lease.lastReminderAt,
        tenant,
        property,
      };
    });
    if (!page) return { items, nextCursor: shown.nextCursor, total: items.length };
    if (page.cursor) return { items, nextCursor: shown.nextCursor };
    const [sum] = await rows<{ total: string; amount: string }>(tx, sql`${cte} select count(*) as total, coalesce(sum(overdue), 0) as amount from standing where ${where}`);
    // Bucket chips count the property/search selection, not the picked bucket.
    const [chips] = await rows<Record<string, string>>(
      tx,
      sql`${cte} select count(*) as "all", count(*) filter (where days_late <= 15) as "1-15", count(*) filter (where days_late between 16 and 30) as "16-30", count(*) filter (where days_late > 30) as "30+"
        from standing where ${base}${inProperty}`,
    );
    const properties = await rows<{ id: string; name: string }>(tx, sql`${cte} select distinct property_id as id, property_name as name from standing where ${base} order by name`);
    return {
      items,
      nextCursor: shown.nextCursor,
      total: Number(sum!.total),
      amount: BigInt(sum!.amount),
      counts: Object.fromEntries(Object.entries(chips!).map(([name, n]) => [name, Number(n)])),
      properties,
    };
  }

  arrears(query: s.In<typeof s.arrearsQuery>) {
    return this.tx.withTx((tx) => this.arrearsRows(tx, query, query));
  }

  sendReminders(user: SessionUser, input: s.In<typeof s.remindSchema>) {
    assertRe(user, 'edit');
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(leases).where(inArray(leases.id, input.leaseIds));
      const tenantList = rows.length ? await this.books.tenants(tx, { ids: rows.map((l) => l.tenantId) }) : [];
      let sent = 0;
      for (const lease of rows) {
        const tenant = tenantList.find((t) => t.id === lease.tenantId);
        if (!tenant || !(input.channel === 'sms' ? tenant.contact.phone : tenant.contact.email)) continue;
        await this.outbox.enqueue(tx, { type: 'rent.reminder', payload: { tenantId: tenant.id, channel: input.channel, message: input.message } });
        await tx.update(leases).set({ lastReminderAt: this.clock.now() }).where(eq(leases.id, lease.id));
        await this.audit.record({ action: 'update', entity: 'lease', entityId: lease.id, entityRef: lease.ref, summary: `Sent rent reminder by ${input.channel.toUpperCase()} to ${tenant.name}`, diff: { reminder: [null, input.message.slice(0, 160)] } });
        sent++;
      }
      return { sent, skipped: input.leaseIds.length - sent };
    });
  }

  // ───── overview ─────

  /** Real-estate income and expenses of one month, from the journal. */
  private async profitAndLoss(tx: Tx, period: string) {
    const rows = await tx
      .select({ type: ledgerAccounts.type, net: sql<string>`coalesce(sum(${journalLines.credit} - ${journalLines.debit}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.ledgerAccountId))
      .where(and(eq(journalLines.departmentId, DEPT), inArray(ledgerAccounts.type, ['income', 'expense']), gte(journalEntries.date, `${period}-01`), lte(journalEntries.date, periodEnd(period))))
      .groupBy(ledgerAccounts.type);
    const income = BigInt(rows.find((r) => r.type === 'income')?.net ?? 0);
    const expenses = -BigInt(rows.find((r) => r.type === 'expense')?.net ?? 0);
    return { income, expenses, net: income - expenses };
  }

  overview(query: s.In<typeof s.overviewQuery>) {
    return this.tx.withTx(async (tx) => {
      const asOf = this.clock.today();
      const period = query.period ?? periodOf(asOf);
      const prev = periodOf(addMonths(`${period}-01`, -1));
      const end = period < periodOf(asOf) ? periodEnd(period) : asOf;
      const trend = lastPeriods(6, `${period}-01`);
      const months = lastPeriods(query.months, `${period}-01`);

      // Rent charges by property and month, with what was paid against them.
      const charged = await rows<{ period: string; property_id: string; due: string; collected: string; overdue: string }>(
        tx,
        sql`select i.period, u.property_id, sum(i.amount) as due, sum(coalesce(p.paid, 0)) as collected,
            coalesce(sum(greatest(i.amount - coalesce(p.paid, 0), 0)) filter (where i.due_date < ${asOf}::date), 0) as overdue
          from real_estate.rent_invoices i
          join real_estate.leases l on l.id = i.lease_id
          join real_estate.units u on u.id = l.unit_id
          left join (select rent_invoice_id, sum(amount) as paid from real_estate.rent_payments
            where reversed_at is null and ${paidDay('paid_at')} <= ${asOf}::date group by 1) p on p.rent_invoice_id = i.id
          where i.kind = 'rent' and i.cancelled_at is null and i.period in (${list([...new Set([...months, prev, period])])})
          group by 1, 2`,
      );
      const money = (p: string, key: 'due' | 'collected' | 'overdue', propertyId?: string) =>
        v.sumOf(charged.filter((c) => c.period === p && (!propertyId || c.property_id === propertyId)), (c) => BigInt(c[key]));

      const master = await this.books.master(tx);
      const got = await collections(tx, [...new Set([...trend, prev, period])]);
      const byType = await occupancyByType(tx, end);
      const units = (list: typeof byType) => {
        const total = list.reduce((n, t) => n + t.total, 0);
        const count = (k: 'occupied' | 'maintenance' | 'reserved') => list.reduce((n, t) => n + (t as typeof t & Record<typeof k, number>)[k], 0);
        const [occupied, maintenance, reserved] = [count('occupied'), count('maintenance'), count('reserved')];
        return { total, occupied, maintenance, reserved, vacant: total - occupied - maintenance - reserved, rate: total ? occupied / total : 0 };
      };
      const occupancy = units(byType);
      const arrears = (await this.arrearsRows(tx, {})).items;
      const pnl = new Map<string, Awaited<ReturnType<LeasesService['profitAndLoss']>>>();
      for (const p of new Set([...trend, prev, period])) pnl.set(p, await this.profitAndLoss(tx, p));
      const live = master.properties.filter((p) => p.status === 'active');

      const open = await tx.select().from(maintenanceTickets).where(notInArray(maintenanceTickets.status, ['done', 'cancelled']));
      const [{ done }] = await tx
        .select({ done: sql<number>`count(*)`.mapWith(Number) })
        .from(maintenanceTickets)
        .where(and(eq(maintenanceTickets.status, 'done'), sql`to_char(${maintenanceTickets.resolvedAt} at time zone 'Africa/Kigali', 'YYYY-MM') = ${period}`));
      const people = await tx.select({ id: users.id, name: users.name }).from(users);
      const openUnits = open.flatMap((t) => t.unitId ?? []);
      const ticketUnits = openUnits.length ? await tx.select().from(units_).where(inArray(units_.id, openUnits)) : [];
      const count = (status: string) => open.filter((m) => m.status === status).length;
      const billed = money(period, 'due');
      const collected = money(period, 'collected');
      return {
        properties: live.length,
        kpis: {
          billed,
          collected,
          rate: v.ratio(collected, billed),
          occupancy,
          occupancyDeltaPts: Math.round((occupancy.rate - units(await occupancyByType(tx, periodEnd(prev))).rate) * 100),
          overdue: { amount: v.sumOf(arrears, (r) => r.balance), tenants: arrears.length, over30: arrears.filter((r) => r.daysLate > 30).length },
          commission: v.commissionEarned(master, got, period),
          commissionPrev: v.commissionEarned(master, got, prev),
          ...pnl.get(period)!,
          netPrev: pnl.get(prev)!.net,
          commissionTrend: trend.map((p) => v.commissionEarned(master, got, p)),
          netTrend: trend.map((p) => pnl.get(p)!.net),
        },
        series: months.map((p) => ({ period: p, due: money(p, 'due'), collected: money(p, 'collected'), overdue: money(p, 'overdue') })),
        byType: byType.map((t) => ({ type: t.type, occupied: t.occupied, total: t.total, rate: t.total ? t.occupied / t.total : 0 })),
        arrears,
        expiring: await this.expiringWith(tx, 60),
        maintenance: {
          counts: { open: count('open'), assigned: count('assigned'), inProgress: count('in-progress'), done },
          rows: open
            .sort((a, b) => PRIORITY[a.priority] - PRIORITY[b.priority] || b.reportedAt.getTime() - a.reportedAt.getTime())
            .map(({ companyId: _, undo: _u, ...t }) => {
              const unit = ticketUnits.find((u) => u.id === t.unitId);
              return {
                ticket: { ...t, resolvedOn: null },
                property: master.properties.find((p) => p.id === t.propertyId),
                unit: unit && (({ companyId: _c, ...u }) => u)(unit),
                assignee: people.find((u) => u.id === t.assigneeId),
              };
            }),
        },
        top: live
          .map((property) => {
            const now = money(period, 'collected', property.id);
            const before = money(prev, 'collected', property.id);
            return { property, collected: now, delta: before ? v.ratio(now - before, before) : 0 };
          })
          .sort((a, b) => Number(b.collected - a.collected)),
      };
    });
  }
}
