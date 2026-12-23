import { checkVersion } from '../finance/finance.shared.js';
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, getTableColumns, desc, eq, gte, inArray, isNotNull, isNull, lte, ne, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import {
  approvals, bills, companyProfile, contracts, contractVersions, documentLinks, documents, payouts, rentInvoices, rentPayments, users,
} from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { addDays, addMonths, at, daysBetween } from '../domain/dates.js';
import { check } from '../domain/permissions.js';
import { ApprovalHandlerRegistry, type ApprovalSubjectHandler } from '../shared/approvals/handlers.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, toPermissionUser, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { keyset } from '../shared/pagination.js';
import { SearchService } from '../shared/search/search.service.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { contractDocumentSchema, contractPatchSchema, contractSchema, contractsQuery, renewalSchema } from './compliance.schemas.js';
import { CONTRACT_EXPIRING_DAYS, contractMonthly, contractState, signBlocker } from './contract.rules.js';

declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    'contract.notice-due': { contractId: string; end: string };
  }
}

type Contract = typeof contracts.$inferSelect;
type Party = { name: string; link?: { type: string; id: string } };
const partiesOf = (c: Contract) => c.parties as Party[];
const otherParty = (c: Contract) => partiesOf(c).at(-1)!.name;

const TABS: Record<string, Contract['category'][]> = {
  leases: ['lease'],
  landlords: ['landlord-management'],
  suppliers: ['supplier', 'service'],
  venues: ['event-venue'],
  sponsorships: ['sponsorship'],
  other: ['employment'],
};
/** Fields a renewal or duplicate starts clean. */
const FRESH = { status: 'draft' as const, archivedAt: null, renewalOfId: null, renewedById: null, endingDecidedAt: null, endingReason: null };
const seesConfidential = (u: SessionUser) => u.role === 'ceo' || u.role === 'finance-manager';

@Injectable()
export class ContractsService implements OnModuleInit, ApprovalSubjectHandler {
  readonly type = 'contract' as const;

  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly approvalsService: ApprovalsService,
    private readonly registry: ApprovalHandlerRegistry,
    private readonly numbering: NumberingService,
    private readonly storage: StorageService,
    private readonly search: SearchService,
    private readonly notify: NotifyService,
    private readonly outbox: OutboxService,
    private readonly events: DomainEventHandlers,
  ) {}

  onModuleInit() {
    this.registry.register(this);
    this.events.on('contract.notice-due', 'owner-reminder', (e) => this.remind(e.contractId, e.end));
  }

  // Approval leaves the status alone: it becomes active only when marked signed.
  async onApproved() {}

  async onRejected(tx: Tx, subjectId: string) {
    await tx.update(contracts).set({ status: 'draft', version: sql`${contracts.version} + 1` }).where(and(eq(contracts.id, subjectId), eq(contracts.status, 'pending-approval')));
  }

  /* ── reads ── */

  list(user: SessionUser, query: z.output<typeof contractsQuery>) {
    const today = this.clock.today();
    const scopeAll = check(toPermissionUser(user), 'contracts', 'view', { asOf: today, grants: user.permissions, department: 'another-department' as never }).ok;
    return this.tx.withTx(async (tx) => {
      const visible = and(
        seesConfidential(user) ? undefined : eq(contracts.confidential, false),
        scopeAll || !user.departmentId ? undefined : eq(contracts.departmentId, user.departmentId as Contract['departmentId']),
      );
      // A contract without an end date sorts last.
      const term = sql`coalesce(${contracts.end}, 'infinity'::date)`;
      const k = keyset(query.sort, { ref: contracts.ref, party: contracts.title, value: contracts.value, term }, 'term', contracts.id, query.cursor);
      const soonest = addDays(today, CONTRACT_EXPIRING_DAYS);
      const like = query.q ? `%${query.q.replace(/[\\%_]/g, '\\$&')}%` : undefined;
      const state =
        query.status === 'awaiting'
          ? inArray(contracts.status, ['draft', 'pending-approval'])
          : query.status === 'active'
            ? and(eq(contracts.status, 'active'), sql`(${contracts.end} is null or ${contracts.end} >= ${today})`)
            : query.status === 'expiring'
              ? and(eq(contracts.status, 'active'), sql`${contracts.end} between ${today} and ${soonest}`)
              : query.status === 'expired'
                ? and(eq(contracts.status, 'active'), sql`${contracts.end} < ${today}`)
                : query.status && query.status !== 'archived'
                  ? eq(contracts.status, query.status)
                  : undefined;
      const rows = await tx
        .select({ contract: getTableColumns(contracts), ownerName: users.name, cursorKey: k.key })
        .from(contracts)
        .innerJoin(users, eq(users.id, contracts.ownerId))
        .where(
          and(
            k.after,
            visible,
            state,
            query.ownerId ? eq(contracts.ownerId, query.ownerId) : undefined,
            like ? sql`(${contracts.ref} ilike ${like} or ${contracts.title} ilike ${like} or ${contracts.parties}::text ilike ${like})` : undefined,
            query.archived || query.status === 'archived' ? isNotNull(contracts.archivedAt) : isNull(contracts.archivedAt),
            query.tab ? inArray(contracts.category, TABS[query.tab]) : undefined,
            query.category ? eq(contracts.category, query.category) : undefined,
            query.departmentId ? eq(contracts.departmentId, query.departmentId) : undefined,
            query.expiringDays ? and(eq(contracts.status, 'active'), gte(contracts.end, today), lte(contracts.end, addDays(today, query.expiringDays))) : undefined,
          ),
        )
        .orderBy(...k.orderBy)
        .limit(query.limit + 1);
      const page = k.page(rows, query.limit, (r) => r.contract.id);

      const view = {
        ...page,
        items: page.items.map(({ contract, ownerName }) => ({ contract, ownerName, state: contractState(contract, today), monthly: contractMonthly(contract) })),
      };
      // KPIs and the people list with the first page only.
      if (query.cursor) return view;
      const soon = addDays(today, CONTRACT_EXPIRING_DAYS);
      const n = (where: ReturnType<typeof sql>) => sql<number>`count(*) filter (where ${where})`.mapWith(Number);
      const [kpis] = await tx
        .select({
          active: n(sql`${contracts.status} = 'active' and (${contracts.end} is null or ${contracts.end} >= ${today})`),
          expiring: n(sql`${contracts.status} = 'active' and ${contracts.end} between ${today} and ${soon}`),
          awaiting: n(sql`${contracts.status} in ('draft', 'pending-approval')`),
          expired: n(sql`${contracts.status} = 'active' and ${contracts.end} < ${today}`),
        })
        .from(contracts)
        .where(and(visible, isNull(contracts.archivedAt)));

      return { ...view, kpis, users: await this.activeUsers(tx) };
    });
  }

  get(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'view');
      const today = this.clock.today();
      const [owner] = await tx.select({ id: users.id, name: users.name }).from(users).where(eq(users.id, c.ownerId));
      const chain = [c.renewedById, c.renewalOfId].filter((x): x is string => !!x);
      const linked = chain.length ? await tx.select({ id: contracts.id, ref: contracts.ref, start: contracts.start }).from(contracts).where(inArray(contracts.id, chain)) : [];
      const approval = await this.approvalOf(tx, c.id);
      return {
        contract: c,
        state: contractState(c, today),
        monthly: contractMonthly(c),
        owner,
        approved: !signBlocker(c.value, approval),
        approval: approval ?? null,
        canEdit: check(toPermissionUser(user), 'contracts', 'edit', { asOf: today, grants: user.permissions, department: c.departmentId as never, ownerId: c.ownerId }).ok,
        users: await this.activeUsers(tx),
        renewal: linked.find((l) => l.id === c.renewedById) ?? null,
        previous: linked.find((l) => l.id === c.renewalOfId) ?? null,
        documents: await this.documentsOf(tx, c.id),
        versions: await tx.select().from(contractVersions).where(eq(contractVersions.contractId, c.id)).orderBy(desc(contractVersions.contractVersion)),
        payments: await this.payments(tx, c, today),
      };
    });
  }

  /* ── commands ── */

  create(user: SessionUser, input: z.output<typeof contractSchema>) {
    assertCan(user, 'contracts', 'create', { department: input.departmentId as never });
    return this.tx.withTx(async (tx) => {
      await this.assertOwner(tx, input.ownerId);
      const [company] = await tx.select({ name: companyProfile.name }).from(companyProfile);
      const { party, end, ...fields } = input;
      const c = await this.insert(
        tx,
        {
          ...fields,
          end: end ?? null,
          renewalDate: end ? addDays(end, -input.noticeDays) : null,
          parties: [{ name: company?.name ?? 'Company' }, { name: party }],
          confidential: input.category === 'employment',
          status: 'draft',
        },
        'Created',
      );
      return this.submit(tx, user, c);
    });
  }

  /** Drafts only; the value changing restarts any approval. */
  update(user: SessionUser, ref: string, input: z.output<typeof contractPatchSchema>, version?: number) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      if (version !== undefined && version !== c.version) throw new AppError('conflict', 'This contract changed. Reload and try again.');
      if (c.status !== 'draft') throw new AppError('conflict', 'Only drafts can be edited.');
      const { party, ...fields } = input;
      const start = input.start ?? c.start;
      const end = input.end ?? c.end;
      if (end && end < start) throw new AppError('invalid', 'End date must be after the start.');
      const noticeDays = input.noticeDays ?? c.noticeDays;
      const next = await this.save(tx, c, {
        ...fields,
        renewalDate: end ? addDays(end, -noticeDays) : null,
        ...(party && { parties: [...partiesOf(c).slice(0, -1), { name: party }] }),
        ...(input.category === 'employment' && { confidential: true }),
      });
      if (next.value !== c.value) await this.approvalsService.cancel(tx, 'contract', c.id);
      await this.snapshot(tx, next, 'Edited');
      await this.log(next, 'update', `Edited ${next.ref}`);
      return next;
    });
  }

  remove(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      if (c.status !== 'draft') throw new AppError('conflict', 'Only drafts can be deleted. Archive it instead.');
      await this.approvalsService.cancel(tx, 'contract', c.id);
      await tx.update(contracts).set({ renewedById: null }).where(eq(contracts.renewedById, c.id));
      await this.search.remove(tx, 'contract', c.id);
      await tx.delete(contracts).where(eq(contracts.id, c.id));
      await this.log(c, 'delete', `Deleted draft ${c.ref}`);
    });
  }

  submitForApproval(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      if (c.status !== 'draft') throw new AppError('conflict', `${c.ref} is ${c.status}.`);
      if (!signBlocker(c.value, await this.approvalOf(tx, c.id))) throw new AppError('conflict', `${c.ref} needs no approval.`);
      return this.submit(tx, user, c);
    });
  }

  sign(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      if (c.status !== 'draft' && c.status !== 'pending-approval') throw new AppError('conflict', `${c.ref} is already ${c.status}.`);
      const blocker = signBlocker(c.value, await this.approvalOf(tx, c.id));
      if (blocker) throw new AppError('conflict', `${c.ref} can't be signed yet. ${blocker}`);
      const next = await this.save(tx, c, { status: 'active' });
      await tx.update(documents).set({ locked: true }).where(inArray(documents.id, (await this.documentsOf(tx, c.id)).map((d) => d.id)));
      await this.snapshot(tx, next, 'Signed');
      await this.scheduleReminder(tx, next);
      await this.log(next, 'update', 'Signed by both parties', { status: [c.status, 'active'] });
      return next;
    });
  }

  requestSignature(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      // shortcut: parties have no email on record, so this is only logged; send mail once contacts exist.
      await this.log(c, 'update', `Signature request resent to ${otherParty(c)}`);
      return { party: otherParty(c) };
    });
  }

  archive(user: SessionUser, ref: string, archived: boolean) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      if (archived && c.archivedAt) throw new AppError('conflict', `${c.ref} is already archived.`);
      const next = await this.save(tx, c, { archivedAt: archived ? this.clock.now() : null });
      await this.log(next, 'update', `${archived ? 'Archived' : 'Restored'} ${c.ref}`);
      return next;
    });
  }

  changeOwner(user: SessionUser, ref: string, ownerId: string, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      const person = await this.assertOwner(tx, ownerId);
      if (ownerId === c.ownerId) throw new AppError('invalid', `${person.name} already owns ${c.ref}.`);
      checkVersion(c.version, ifMatch);
      const next = await this.save(tx, c, { ownerId });
      await this.log(next, 'update', `Owner changed to ${person.name}`, { ownerId: [c.ownerId, ownerId] });
      return next;
    });
  }

  letEnd(user: SessionUser, ref: string, reason: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      if (!c.end) throw new AppError('invalid', 'This contract has no end date.');
      if (c.endingDecidedAt) throw new AppError('conflict', `${c.ref} is already set to end.`);
      const next = await this.save(tx, c, { endingDecidedAt: this.clock.today(), endingReason: reason || null, autoRenew: false });
      await this.log(next, 'update', `Decided to let ${c.ref} end on ${c.end}`, reason ? { comment: [null, reason] } : undefined);
      return next;
    });
  }

  undoLetEnd(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      if (!c.endingDecidedAt) throw new AppError('conflict', `${c.ref} is not set to end.`);
      const next = await this.save(tx, c, { endingDecidedAt: null, endingReason: null });
      await this.log(next, 'update', `Reversed the decision to let ${c.ref} end`);
      return next;
    });
  }

  renew(user: SessionUser, ref: string, input: z.output<typeof renewalSchema>) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      if (c.renewedById) throw new AppError('conflict', `A renewal already exists for ${c.ref}.`);
      if (c.end && input.start <= c.end) throw new AppError('invalid', `Start after the current term ends (${c.end}).`);
      const end = addDays(addMonths(input.start, input.months), -1);
      const draft = await this.insert(
        tx,
        { ...this.copy(c), ...FRESH, start: input.start, end, renewalDate: addDays(end, -c.noticeDays), value: input.monthly * BigInt(input.months), renewalOfId: c.id },
        `Renewal of ${c.ref} drafted:`,
      );
      await this.save(tx, c, { renewedById: draft.id, endingDecidedAt: null, endingReason: null });
      await this.log(c, 'update', `Renewal started — draft ${draft.ref}`);
      return draft;
    });
  }

  duplicate(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const c = await this.load(tx, user, ref, 'edit');
      return this.insert(tx, { ...this.copy(c), ...FRESH, title: `${c.title} (copy)` }, `Duplicated from ${c.ref}:`);
    });
  }

  async addDocument(user: SessionUser, ref: string, input: z.output<typeof contractDocumentSchema>) {
    const upload = await this.storage.verifyUpload(input.uploadKey);
    return this.tx.withTx(async (tx) => {
      // The row lock in `load` keeps version numbers unique.
      const c = await this.load(tx, user, ref, 'edit');
      const version = (await this.documentsOf(tx, c.id)).reduce((m, d) => Math.max(m, d.docVersion), 0) + 1;
      const doc = await this.storage.createDocument(tx, upload, {
        name: input.name,
        folder: 'contracts',
        docVersion: version,
        confidential: c.confidential,
        link: { entityType: 'contract', entityId: c.id },
      });
      if (c.status === 'active') await tx.update(documents).set({ locked: true }).where(eq(documents.id, doc.id));
      await this.snapshot(tx, c, `Uploaded ${input.name}`, doc.id);
      await this.log(c, 'update', `Uploaded ${input.name} (v${version})`);
      return { id: doc.id, version };
    });
  }

  /* ── internals ── */

  /** Locks the row for edits; applies visibility, department, owner and confidentiality. */
  private async load(tx: Tx, user: SessionUser, ref: string, action: 'view' | 'edit'): Promise<Contract> {
    const q = tx.select().from(contracts).where(z.uuid().safeParse(ref).success ? eq(contracts.id, ref) : eq(contracts.ref, ref));
    const [c] = await (action === 'edit' ? q.for('update') : q);
    if (!c) throw new AppError('not-found', `Contract ${ref} not found.`);
    if (c.confidential && !seesConfidential(user)) throw new AppError('forbidden', 'This contract is confidential.');
    assertCan(user, 'contracts', action, { department: c.departmentId as never, ownerId: c.ownerId });
    return c;
  }

  private async assertOwner(tx: Tx, id: string) {
    const [person] = await tx.select({ name: users.name, status: users.status }).from(users).where(eq(users.id, id));
    if (!person || person.status !== 'active') throw new AppError('not-found', 'Person not found.');
    return person;
  }

  private copy(c: Contract) {
    const { id: _id, ref: _ref, companyId: _company, createdAt: _at, updatedAt: _up, createdBy: _by, version: _v, ...rest } = c;
    return rest;
  }

  private async insert(tx: Tx, values: Omit<typeof contracts.$inferInsert, 'ref' | 'companyId' | 'createdBy'>, verb: string) {
    const { companyId, userId } = CompanyContext.require();
    const ref = await this.numbering.next(tx, companyId, 'contract');
    const [c] = await tx.insert(contracts).values({ ...values, ref, companyId, createdBy: userId }).returning();
    await this.snapshot(tx, c, 'Created');
    await this.index(tx, c);
    await this.log(c, 'create', `${verb} ${c.category} contract ${c.ref}`);
    return c;
  }

  private async save(tx: Tx, c: Contract, set: Partial<typeof contracts.$inferInsert>) {
    const [row] = await tx.update(contracts).set({ ...set, version: c.version + 1 }).where(eq(contracts.id, c.id)).returning();
    await this.index(tx, row);
    return row;
  }

  private async submit(tx: Tx, user: SessionUser, c: Contract) {
    const { route } = await this.approvalsService.submit(tx, {
      subjectType: 'contract',
      subjectId: c.id,
      subjectRef: c.ref,
      title: `Contract ${c.ref}: ${c.title}`,
      amount: c.value,
      departmentId: c.departmentId,
      requesterId: user.userId,
    });
    return route.length ? this.save(tx, c, { status: 'pending-approval' }) : c;
  }

  private async approvalOf(tx: Tx, contractId: string) {
    const [a] = await tx
      .select({ status: approvals.status, amount: approvals.amount, id: approvals.id })
      .from(approvals)
      .where(and(eq(approvals.subjectType, 'contract'), eq(approvals.subjectId, contractId), ne(approvals.status, 'skipped')))
      .orderBy(desc(approvals.id))
      .limit(1);
    return a;
  }

  private async snapshot(tx: Tx, c: Contract, note: string, documentId?: string) {
    const { companyId, userId } = CompanyContext.require();
    const [{ next }] = await tx
      .select({ next: sql<number>`coalesce(max(${contractVersions.contractVersion}), 0) + 1`.mapWith(Number) })
      .from(contractVersions)
      .where(eq(contractVersions.contractId, c.id));
    await tx.insert(contractVersions).values({ companyId, createdBy: userId, contractId: c.id, contractVersion: next, snapshot: JSON.parse(JSON.stringify(c)), documentId, note });
  }

  private async index(tx: Tx, c: Contract) {
    // The search index has no confidentiality flag, so confidential contracts stay out of it.
    if (c.confidential) return this.search.remove(tx, 'contract', c.id);
    await this.search.index(tx, {
      entityType: 'contract',
      entityId: c.id,
      title: `${c.ref} ${c.title}`,
      body: partiesOf(c).map((p) => p.name).join(' '),
      href: `/contracts/${c.ref}`,
      module: 'contracts',
      departmentId: c.departmentId,
    });
  }

  private log(c: Contract, action: 'create' | 'update' | 'delete', summary: string, diff?: Record<string, [unknown, unknown]>) {
    return this.audit.record({ action, entity: 'contract', entityId: c.id, entityRef: c.ref, summary, diff });
  }

  /** Fires on the notice date (end − noticeDays); stale events are ignored by the handler. */
  private async scheduleReminder(tx: Tx, c: Contract) {
    if (!c.end) return;
    const day = addDays(c.end, -c.noticeDays);
    const today = this.clock.today();
    await this.outbox.enqueue(tx, {
      type: 'contract.notice-due',
      payload: { contractId: c.id, end: c.end },
      key: `${c.id}:${c.end}`,
      availableAt: new Date(at(day > today ? day : today)),
    });
  }

  private remind(contractId: string, end: string) {
    return this.tx.withTx(async (tx) => {
      const [c] = await tx.select().from(contracts).where(eq(contracts.id, contractId));
      if (!c || c.status !== 'active' || c.end !== end || c.renewedById || c.archivedAt) return;
      const left = daysBetween(this.clock.today(), end);
      await this.notify.notify(tx, {
        userIds: [c.ownerId],
        type: 'deadline',
        module: 'compliance',
        title: c.endingDecidedAt ? `${c.ref}: tell ${otherParty(c)} it ends on ${end}` : `${c.ref}: notice period starts`,
        body: `${c.title} ends on ${end} (${left} days). Notice is ${c.noticeDays} days.`,
        href: `/contracts/${c.ref}`,
      });
    });
  }

  private activeUsers(tx: Tx) {
    return tx.select({ id: users.id, name: users.name }).from(users).where(eq(users.status, 'active')).orderBy(users.name);
  }

  private documentsOf(tx: Tx, contractId: string) {
    return tx
      .select({ id: documents.id, name: documents.name, docVersion: documents.docVersion, createdAt: documents.createdAt, sizeBytes: documents.sizeBytes, uploadedAt: documents.uploadedAt })
      .from(documentLinks)
      .innerJoin(documents, eq(documents.id, documentLinks.documentId))
      .where(and(eq(documentLinks.entityType, 'contract'), eq(documentLinks.entityId, contractId)))
      .orderBy(desc(documents.docVersion));
  }

  /** Money that moved under a contract: rent for leases, payouts for landlords, bills otherwise. */
  private async payments(tx: Tx, c: Contract, today: string) {
    const link = partiesOf(c).find((p) => p.link)?.link;
    if (link?.type === 'lease') {
      const invoices = await tx.select().from(rentInvoices).where(eq(rentInvoices.leaseId, link.id));
      const paid = await tx.select().from(rentPayments).where(eq(rentPayments.leaseId, link.id));
      return [
        ...paid.map((p) => ({ id: p.id, ref: p.ref, date: p.paidAt.toISOString().slice(0, 10), amount: p.amount, status: 'paid' })),
        ...invoices
          .filter((i) => !paid.some((p) => p.rentInvoiceId === i.id))
          .map((i) => ({ id: i.id, ref: i.ref, date: i.dueDate, amount: i.amount, status: i.dueDate < today ? 'overdue' : 'upcoming' })),
      ].sort((a, b) => b.date.localeCompare(a.date));
    }
    if (link?.type === 'landlord') {
      const rows = await tx.select().from(payouts).where(and(eq(payouts.landlordId, link.id), ne(payouts.status, 'rejected'))).orderBy(desc(payouts.createdAt));
      return rows.map((p) => ({ id: p.id, ref: p.ref, date: p.createdAt.toISOString().slice(0, 10), amount: p.net, status: p.status === 'paid' ? 'paid' : 'in-review' }));
    }
    const match = or(link?.type === 'supplier' ? eq(bills.supplierId, link.id) : undefined, eq(bills.supplierName, otherParty(c)));
    const rows = await tx.select().from(bills).where(and(ne(bills.status, 'void'), match)).orderBy(desc(bills.billDate));
    return rows.map((b) => ({
      id: b.id,
      ref: b.supplierRef ?? b.ref,
      date: b.billDate,
      amount: b.net + b.vat,
      status: b.status === 'paid' ? 'paid' : b.dueDate < today ? 'overdue' : 'in-review',
    }));
  }
}
