import { Injectable, type OnModuleInit } from '@nestjs/common';
import { CommsService } from '../../comms/comms.service.js';
import { and, getTableColumns, eq, gte, ilike, inArray, isNull, lt, lte, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { orders } from '../../database/schema/ecommerce.js';
import { invoiceLines, invoices, journalEntries, transactions } from '../../database/schema/finance.js';
import { TxService } from '../../database/tx.service.js';
import { EbmAdapter } from '../../shared/adapters/adapters.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { NumberingService } from '../../shared/numbering/numbering.service.js';
import { DomainEventHandlers } from '../../shared/outbox/events.js';
import { OutboxService } from '../../shared/outbox/outbox.service.js';
import { keyset } from '../../shared/pagination.js';
import { SearchService } from '../../shared/search/search.service.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { type invoicePatch, type invoiceQuery, type invoiceSchema, type paymentSchema } from '../finance.schemas.js';
import { checkVersion, deptScope, fmt, found, incomeCodeFor } from '../finance.shared.js';
import { LEDGER } from '../ledger/accounts.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { totalsOf } from '../transactions/matching.js';
import { TransactionsService } from '../transactions/transactions.service.js';

declare module '../../shared/outbox/events.js' {
  interface DomainEventMap {
    'invoice.issued': { ref: string; ebmNumber: string; total: string; email?: string; phone?: string };
  }
}

export type InvoiceInput = z.output<typeof invoiceSchema>;
type InvoiceRow = typeof invoices.$inferSelect;
type Customer = InvoiceInput['customer'];

/** What stops a draft from being issued. */
export function invoiceIssueError(inv: Pick<InvoiceInput, 'customer' | 'issueDate' | 'dueDate'> & { lines: { description: string; quantity: number; unitPrice: bigint }[] }) {
  if (!inv.customer.name.trim()) return 'Choose who to bill.';
  if (!inv.lines.length) return 'Add at least one item.';
  for (const l of inv.lines) {
    if (!l.description.trim()) return 'Describe the item.';
    if (!(l.quantity >= 1)) return 'Quantity must be 1 or more.';
    if (l.unitPrice <= 0n) return 'Unit price must be a whole number of RWF.';
  }
  if (inv.dueDate < inv.issueDate) return "Due date can't be before the invoice date.";
  return undefined;
}

@Injectable()
export class InvoicesService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly numbering: NumberingService,
    private readonly outbox: OutboxService,
    private readonly handlers: DomainEventHandlers,
    private readonly search: SearchService,
    private readonly ebm: EbmAdapter,
    private readonly clock: Clock,
    private readonly comms: CommsService,
    private readonly transactionsService: TransactionsService,
  ) {}

  onModuleInit() {
    this.handlers.on('invoice.issued', 'customer', async (e) => {
      const body = `Invoice ${e.ref}: ${e.total} RWF. EBM ${e.ebmNumber}.`;
      await this.comms.send('generic', { email: e.email, phone: e.phone }, {}, undefined, { subject: `Invoice ${e.ref}`, text: body });
    });
  }

  private state(inv: InvoiceRow) {
    return inv.status === 'issued' && inv.dueDate < this.clock.today() ? 'overdue' : inv.status;
  }

  private async view(tx: Tx, rows: InvoiceRow[]) {
    const lines = rows.length ? await tx.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, rows.map((r) => r.id))) : [];
    return rows.map((invoice) => {
      const own = lines.filter((l) => l.invoiceId === invoice.id);
      return { ...invoice, lines: own, state: this.state(invoice), totals: totalsOf(own) };
    });
  }

  list(user: SessionUser, q: z.output<typeof invoiceQuery>) {
    const scope = deptScope(user);
    const today = this.clock.today();
    const overdue = and(eq(invoices.status, 'issued'), lt(invoices.dueDate, today))!;
    const name = sql<string>`${invoices.customer} ->> 'name'`;
    const lineTotal = sql`(select coalesce(sum(round(l.quantity * l.unit_price * case when l.vat = 'standard' then 1.18 else 1 end)), 0) from ${invoiceLines} l where l.invoice_id = ${invoices.id})`;
    const tab = q.tab === 'all' ? undefined : q.tab === 'overdue' ? overdue : eq(invoices.status, q.tab);
    // Everything but the status tab, so each tab can show its count.
    const base = and(
      scope ? eq(invoices.departmentId, scope) : undefined,
      q.departmentId ? eq(invoices.departmentId, q.departmentId) : undefined,
      q.from ? gte(invoices.issueDate, q.from) : undefined,
      q.to ? lte(invoices.issueDate, q.to) : undefined,
      q.q ? or(ilike(invoices.ref, `%${q.q}%`), ilike(name, `%${q.q}%`)) : undefined,
    );
    const where = and(base, tab, q.status ? eq(invoices.status, q.status) : undefined, q.overdue ? overdue : undefined);
    return this.tx.withTx(async (tx) => {
      const k = keyset(q.sort, { ref: invoices.ref, customer: name, dept: invoices.departmentId, issued: invoices.issueDate, due: invoices.dueDate, total: lineTotal, status: invoices.status }, '-ref', invoices.id, q.cursor);
      const rows = await tx
        .select({ ...getTableColumns(invoices), cursorKey: k.key })
        .from(invoices)
        .where(and(where, k.after))
        .orderBy(...k.orderBy)
        .limit(q.limit + 1);
      const page = k.page(rows, q.limit);
      const view = { ...page, items: await this.view(tx, page.items) };
      // Counts and header KPIs with the first page only; later pages reuse them.
      if (q.cursor) return view;
      const n = sql<number>`count(*)`.mapWith(Number);
      const late = sql<number>`count(*) filter (where ${overdue})`.mapWith(Number);
      const statuses = await tx.select({ status: invoices.status, n, late }).from(invoices).where(base).groupBy(invoices.status);
      const of = (st: string) => statuses.find((x) => x.status === st)?.n ?? 0;
      const lateCount = statuses.reduce((s, x) => s + x.late, 0);
      const counts = { all: statuses.reduce((s, x) => s + x.n, 0), draft: of('draft'), issued: of('issued'), overdue: lateCount, paid: of('paid'), void: of('void') };
      // Header KPIs ignore the search box. shortcut: totals every open invoice; a SQL sum with the VAT rounding replaces it if that grows large.
      const open = await this.view(tx, await tx.select().from(invoices).where(and(scope ? eq(invoices.departmentId, scope) : undefined, eq(invoices.status, 'issued'))));
      const sum = (list: typeof open) => list.reduce((s, i) => s + i.totals.total, 0n);
      const lateOnes = open.filter((i) => i.state === 'overdue');
      const [{ drafts }] = await tx.select({ drafts: n.as('drafts') }).from(invoices).where(and(scope ? eq(invoices.departmentId, scope) : undefined, eq(invoices.status, 'draft')));
      return {
        ...view,
        total: counts[q.tab],
        counts,
        summary: { open: { amount: sum(open), count: open.length }, overdue: { amount: sum(lateOnes), count: lateOnes.length }, drafts },
      };
    });
  }

  get(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(invoices).where(eq(invoices.ref, ref));
      const inv = found(row, 'Invoice');
      assertCan(user, 'invoices', 'view', { department: inv.departmentId });
      const [payment] = inv.transactionId ? await tx.select().from(transactions).where(eq(transactions.id, inv.transactionId)) : [];
      const link = (inv.customer as Customer).link;
      const [order] = link?.type === 'order' ? await tx.select({ ref: orders.ref }).from(orders).where(eq(orders.id, link.id)) : [];
      const [view] = await this.view(tx, [inv]);
      return { ...view, payment, order };
    });
  }

  /** Also for other modules (orders billed by invoice). Permission checks belong to the caller. */
  async createDraft(tx: Tx, input: InvoiceInput) {
    const { companyId, userId } = CompanyContext.require();
    const ref = await this.numbering.next(tx, companyId, 'invoice');
    const { lines, ...head } = input;
    const [inv] = await tx.insert(invoices).values({ ...head, ref, companyId, createdBy: userId }).returning();
    await this.writeLines(tx, inv.id, lines);
    await this.index(tx, inv);
    await this.audit.record({ action: 'create', entity: 'invoice', entityId: inv.id, entityRef: ref, summary: `Drafted ${ref} for ${input.customer.name || 'a new customer'}` });
    return (await this.view(tx, [inv]))[0];
  }

  create(user: SessionUser, input: InvoiceInput) {
    assertCan(user, 'invoices', 'create', { department: input.departmentId });
    return this.tx.withTx((tx) => this.createDraft(tx, input));
  }

  private async writeLines(tx: Tx, invoiceId: string, lines: InvoiceInput['lines']) {
    const { companyId } = CompanyContext.require();
    await tx.delete(invoiceLines).where(eq(invoiceLines.invoiceId, invoiceId));
    await tx.insert(invoiceLines).values(lines.map((l) => ({ ...l, companyId, invoiceId })));
  }

  private index(tx: Tx, inv: InvoiceRow) {
    return this.search.index(tx, {
      entityType: 'invoice',
      entityId: inv.id,
      title: `${inv.ref} ${(inv.customer as Customer).name}`,
      href: `/finance/invoices/${inv.ref}`,
      module: 'invoices',
      departmentId: inv.departmentId,
    });
  }

  private async lock(tx: Tx, ref: string) {
    const [row] = await tx.select().from(invoices).where(eq(invoices.ref, ref)).for('update');
    return found(row, 'Invoice');
  }

  private draft(inv: InvoiceRow) {
    if (inv.status !== 'draft') throw new AppError('conflict', `${inv.ref} is already ${inv.status} and can no longer be edited — only credited.`);
    return inv;
  }

  saveDraft(user: SessionUser, ref: string, patch: z.output<typeof invoicePatch>, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const inv = this.draft(await this.lock(tx, ref));
      assertCan(user, 'invoices', 'edit', { department: inv.departmentId });
      if (patch.departmentId) assertCan(user, 'invoices', 'edit', { department: patch.departmentId });
      checkVersion(inv.version, ifMatch);
      const { lines, ...head } = patch;
      const [next] = await tx.update(invoices).set({ ...head, version: inv.version + 1 }).where(eq(invoices.id, inv.id)).returning();
      if (lines) await this.writeLines(tx, inv.id, lines);
      await this.index(tx, next);
      await this.audit.record({ action: 'update', entity: 'invoice', entityId: inv.id, entityRef: ref, summary: `Saved draft ${ref}` });
      return (await this.view(tx, [next]))[0];
    });
  }

  discard(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const inv = this.draft(await this.lock(tx, ref));
      assertCan(user, 'invoices', 'edit', { department: inv.departmentId });
      await tx.delete(invoices).where(eq(invoices.id, inv.id));
      await this.search.remove(tx, 'invoice', inv.id);
      await this.audit.record({ action: 'delete', entity: 'invoice', entityId: inv.id, entityRef: ref, summary: `Deleted draft ${ref}` });
    });
  }

  /** EBM number from RRA, then the invoice is locked and booked. The RRA call happens between two transactions. */
  async issue(ref: string, sentVia: ('email' | 'sms')[]) {
    const before = await this.tx.withTx(async (tx) => {
      const inv = this.draft(await this.lock(tx, ref));
      const [view] = await this.view(tx, [inv]);
      const customer = inv.customer as Customer;
      const error = invoiceIssueError({ customer, issueDate: inv.issueDate, dueDate: inv.dueDate, lines: view.lines });
      if (error) throw new AppError('invalid', error);
      if (sentVia.includes('email') && !customer.email) throw new AppError('invalid', 'Add an email to send to.');
      if (sentVia.includes('sms') && !customer.phone) throw new AppError('invalid', 'Add a phone number to send to.');
      await this.ledger.assertOpen(tx, inv.issueDate);
      return view;
    });
    // The invoice ref is RRA's dedupe key: a retry after a failure below gets the same number.
    const { ebmNumber } = await this.ebm.issueInvoice({ reference: ref, buyerTin: (before.customer as Customer).tin, total: before.totals.total, vat: before.totals.vat });
    return this.tx.withTx(async (tx) => {
      const inv = this.draft(await this.lock(tx, ref));
      if (inv.version !== before.version) throw new AppError('conflict', `${ref} changed while it was being issued. Try again.`);
      const { subtotal, vat, total } = before.totals;
      const dept = inv.departmentId;
      await this.ledger.post(tx, {
        date: inv.issueDate,
        memo: `Invoice ${ref}`,
        source: { type: 'invoice', id: inv.id, ref },
        lines: [
          { account: LEDGER.receivable, debit: total, departmentId: dept },
          { account: incomeCodeFor(dept), credit: subtotal, departmentId: dept },
          { account: LEDGER.vat, credit: vat, departmentId: dept },
        ],
      });
      await tx.update(invoices).set({ status: 'issued', ebmNumber, sentVia, version: inv.version + 1 }).where(eq(invoices.id, inv.id));
      const customer = inv.customer as Customer;
      if (sentVia.length) {
        await this.outbox.enqueue(tx, {
          type: 'invoice.issued',
          payload: { ref, ebmNumber, total: fmt(total), email: sentVia.includes('email') ? customer.email : undefined, phone: sentVia.includes('sms') ? customer.phone : undefined },
        });
      }
      await this.audit.record({ action: 'update', entity: 'invoice', entityId: inv.id, entityRef: ref, summary: `Issued ${ref} (EBM ${ebmNumber})`, diff: { status: ['draft', 'issued'] } });
      return { ref, ebmNumber, total };
    });
  }

  void(ref: string, reason: string) {
    return this.tx.withTx(async (tx) => {
      const inv = await this.lock(tx, ref);
      if (inv.status !== 'issued') throw new AppError('conflict', `Only open invoices can be voided. ${ref} is ${inv.status}.`);
      // The issue entry. Payment entries of an undone match also carry this source but move money, so skip those.
      const entries = await tx
        .select({ id: journalEntries.id })
        .from(journalEntries)
        .where(
          and(
            eq(journalEntries.sourceType, 'invoice'),
            eq(journalEntries.sourceId, inv.id),
            isNull(journalEntries.reversesId),
            sql`not exists (select 1 from finance.journal_entries r where r.reverses_id = ${journalEntries.id})`,
            sql`not exists (select 1 from finance.transactions t where t.journal_entry_id = ${journalEntries.id})`,
          ),
        );
      for (const e of entries) await this.ledger.reverse(tx, e.id, `voided ${ref}: ${reason}`);
      await tx.update(invoices).set({ status: 'void', voidReason: reason, version: inv.version + 1 }).where(eq(invoices.id, inv.id));
      await this.audit.record({ action: 'update', entity: 'invoice', entityId: inv.id, entityRef: ref, summary: `Voided ${ref}: ${reason}`, diff: { status: ['issued', 'void'] } });
      return { ref };
    });
  }

  recordPayment(user: SessionUser, ref: string, input: z.output<typeof paymentSchema>) {
    const today = this.clock.today();
    const paidOn = input.date ?? today;
    if (paidOn > today) throw new AppError('invalid', "Date can't be in the future.");
    return this.tx.withTx(async (tx) => {
      const inv = await this.lock(tx, ref);
      assertCan(user, 'invoices', 'edit', { department: inv.departmentId });
      if (inv.status !== 'issued') throw new AppError('conflict', `Only issued invoices can be paid. ${ref} is ${inv.status}.`);
      const [view] = await this.view(tx, [inv]);
      const paid = await this.ledger.moveMoney(tx, {
        accountId: input.accountId,
        amount: view.totals.total,
        direction: 'in',
        ledgerCode: LEDGER.receivable,
        category: incomeCodeFor(inv.departmentId),
        departmentId: inv.departmentId,
        date: paidOn,
        memo: ref,
        source: { type: 'invoice', id: inv.id, ref },
        counterparty: (inv.customer as Customer).name,
        reference: input.reference ?? ref,
      });
      await tx.update(invoices).set({ status: 'paid', paidAt: paidOn, transactionId: paid.transactionId, version: inv.version + 1 }).where(eq(invoices.id, inv.id));
      await this.transactionsService.settleOrder(tx, inv, paid.transactionId, true);
      await this.audit.record({ action: 'update', entity: 'invoice', entityId: inv.id, entityRef: ref, summary: `Recorded payment for ${ref}`, diff: { status: ['issued', 'paid'] } });
      return { ref, transaction: paid.ref };
    });
  }
}
