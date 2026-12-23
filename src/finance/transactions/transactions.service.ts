import { Injectable } from '@nestjs/common';
import { and, getTableColumns, eq, gte, ilike, inArray, isNull, lte, ne, or, sql, type SQL } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { orders } from '../../database/schema/ecommerce.js';
import { accounts, invoiceLines, invoices, transactions } from '../../database/schema/finance.js';
import { TxService } from '../../database/tx.service.js';
import type { DepartmentId } from '../../domain/common.js';
import { addDays } from '../../domain/dates.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { keyset } from '../../shared/pagination.js';
import type { categorySchema, categoryUndoSchema, splitSchema, txQuery } from '../finance.schemas.js';
import { assertUndoable, checkVersion, deptScope, fmt, found, incomeCodeFor } from '../finance.shared.js';
import { LEDGER } from '../ledger/accounts.js';
import { LedgerService } from '../ledger/ledger.service.js';
import { matchCandidates, totalsOf, type OpenInvoice } from './matching.js';

export type TxRow = typeof transactions.$inferSelect;

/** Lines booked by another record can only change through that record. */
const FREE_SOURCES = ['manual', 'statement', 'import', 'split', 'petty-cash'];
const isTransfer = sql`(${transactions.transferId} is not null or ${transactions.ledgerCode} = ${LEDGER.transfer})`;
const NOT_CATEGORIES: string[] = [LEDGER.receivable, LEDGER.payable, LEDGER.suspense, LEDGER.transfer];

@Injectable()
export class TransactionsService {
  constructor(
    private readonly tx: TxService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  list(user: SessionUser, f: z.output<typeof txQuery>) {
    const scope = deptScope(user);
    const like = f.q ? `%${f.q.replace(/[\\%_]/g, '\\$&')}%` : undefined;
    const base: (SQL | undefined)[] = [
      ne(transactions.status, 'void'),
      f.from ? gte(transactions.date, f.from) : undefined,
      f.to ? lte(transactions.date, f.to) : undefined,
      f.accountId ? eq(transactions.accountId, f.accountId) : undefined,
      f.departmentId ? eq(transactions.departmentId, f.departmentId) : undefined,
      scope ? eq(transactions.departmentId, scope) : undefined,
      f.ledgerCode ? eq(transactions.ledgerCode, f.ledgerCode) : undefined,
      like
        ? or(ilike(transactions.description, like), ilike(transactions.counterparty, like), ilike(transactions.ref, like), ilike(transactions.reference, like))
        : undefined,
    ];
    const views = {
      all: sql`true`,
      income: sql`(${transactions.direction} = 'in' and not ${isTransfer})`,
      expense: sql`(${transactions.direction} = 'out' and not ${isTransfer})`,
      'needs-category': sql`${transactions.ledgerCode} = ''`,
      unmatched: sql`${transactions.status} = 'pending'`,
    };
    const k = keyset(f.sort, { date: transactions.date, amount: transactions.amount }, '-date', transactions.id, f.cursor);
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select({ ...getTableColumns(transactions), cursorKey: k.key })
        .from(transactions)
        .where(and(...base, views[f.view], k.after))
        .orderBy(...k.orderBy)
        .limit(f.limit + 1);
      // Counts and totals with the first page only; later pages reuse them.
      if (f.cursor) return k.page(rows, f.limit);
      const count = (v: keyof typeof views) => sql<number>`count(*) filter (where ${views[v]})`.mapWith(Number);
      const [counts] = await tx
        .select({ all: count('all'), income: count('income'), expense: count('expense'), needsCategory: count('needs-category'), unmatched: count('unmatched') })
        .from(transactions)
        .where(and(...base));
      const sum = (dir: 'in' | 'out') => sql<string>`coalesce(sum(${transactions.amount}) filter (where ${transactions.direction} = ${dir} and not ${isTransfer}), 0)`;
      const [totals] = await tx.select({ in: sum('in'), out: sum('out') }).from(transactions).where(and(...base, views[f.view]));
      const { needsCategory, ...rest } = counts;
      return {
        ...k.page(rows, f.limit),
        counts: { ...rest, 'needs-category': needsCategory },
        totals: { in: BigInt(totals.in), out: BigInt(totals.out), net: BigInt(totals.in) - BigInt(totals.out) },
      };
    });
  }

  get(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(transactions).where(eq(transactions.ref, ref));
      const t = found(row, 'Transaction');
      const scope = deptScope(user);
      if (scope && t.departmentId !== scope) throw new AppError('forbidden', 'This belongs to another department.');
      const [account] = await tx.select().from(accounts).where(eq(accounts.id, t.accountId));
      const [linked] = t.sourceType === 'invoice' ? await tx.select().from(invoices).where(eq(invoices.id, t.sourceId!)) : [];
      const [pair] = t.transferId ? await tx.select().from(transactions).where(and(eq(transactions.transferId, t.transferId), ne(transactions.id, t.id))) : [];
      return { tx: t, account, candidates: matchCandidates(t, await this.openInvoices(tx)), linked, pair, locked: await this.ledger.isLocked(tx, t.date) };
    });
  }

  private async openInvoices(tx: Tx): Promise<OpenInvoice[]> {
    const rows = await tx.select().from(invoices).where(eq(invoices.status, 'issued'));
    if (!rows.length) return [];
    const lines = await tx.select().from(invoiceLines).where(inArray(invoiceLines.invoiceId, rows.map((r) => r.id)));
    return rows.map((r) => ({
      id: r.id,
      ref: r.ref,
      customerName: (r.customer as { name: string }).name,
      issueDate: r.issueDate,
      dueDate: r.dueDate,
      departmentId: r.departmentId,
      lines: lines.filter((l) => l.invoiceId === r.id).map((l) => ({ description: l.description })),
      total: totalsOf(lines.filter((l) => l.invoiceId === r.id)).total,
    }));
  }

  /** Locks the line and refuses voided, locked-month and record-owned ones. */
  private async editable(tx: Tx, ref: string, ifMatch?: number): Promise<TxRow> {
    const [row] = await tx.select().from(transactions).where(eq(transactions.ref, ref)).for('update');
    const t = found(row, 'Transaction');
    checkVersion(t.version, ifMatch);
    if (t.status === 'void') throw new AppError('conflict', `${t.ref} was excluded. Restore it first.`);
    if (t.sourceType && !FREE_SOURCES.includes(t.sourceType)) throw new AppError('conflict', `${t.ref} belongs to a ${t.sourceType}. Change it there.`);
    if (t.transferId) throw new AppError('conflict', `${t.ref} is part of a transfer. Reverse the transfer first.`);
    await this.ledger.assertOpen(tx, t.date);
    return t;
  }

  private patch(tx: Tx, id: string, values: Partial<typeof transactions.$inferInsert>) {
    return tx.update(transactions).set({ ...values, version: sql`${transactions.version} + 1` }).where(eq(transactions.id, id));
  }

  private record(t: TxRow, summary: string, diff?: Record<string, [unknown, unknown]>) {
    return this.audit.record({ action: 'update', entity: 'transaction', entityId: t.id, entityRef: t.ref, summary, diff });
  }

  /** Books a money-in line against an open invoice: invoice paid, line categorised like the invoice. */
  match(ref: string, invoiceId: string) {
    return this.tx.withTx(async (tx) => {
      const t = await this.editable(tx, ref);
      const [row] = await tx.select().from(invoices).where(eq(invoices.id, invoiceId)).for('update');
      const inv = found(row, 'Invoice');
      if (inv.status !== 'issued') throw new AppError('conflict', `${inv.ref} is ${inv.status}. Only open invoices can be matched.`);
      if (t.direction !== 'in') throw new AppError('invalid', 'Only money in can pay an invoice.');
      const { total } = totalsOf(await tx.select().from(invoiceLines).where(eq(invoiceLines.invoiceId, inv.id)));
      if (t.amount < total) {
        throw new AppError('invalid', `${fmt(t.amount)} RWF is less than the ${fmt(total)} RWF due. Part payments aren't supported yet — categorise it instead.`);
      }
      await this.ledger.rebook(tx, t, LEDGER.receivable, inv.departmentId, `matched to ${inv.ref}`);
      await this.patch(tx, t.id, { status: 'cleared', ledgerCode: incomeCodeFor(inv.departmentId), departmentId: inv.departmentId, sourceType: 'invoice', sourceId: inv.id });
      await tx.update(invoices).set({ status: 'paid', paidAt: t.date, transactionId: t.id, version: inv.version + 1 }).where(eq(invoices.id, inv.id));
      await this.settleOrder(tx, inv, t.id, true);
      await this.record(t, `Matched ${t.ref} to ${inv.ref}; invoice paid`);
      return { invoice: inv.ref, overpaid: t.amount - total };
    });
  }

  undoMatch(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(transactions).where(eq(transactions.ref, ref)).for('update');
      const t = found(row, 'Transaction');
      const [inv] = t.sourceType === 'invoice' ? await tx.select().from(invoices).where(eq(invoices.id, t.sourceId!)).for('update') : [];
      // A match bumps the line's version; a recorded payment leaves it at 1 (void the invoice flow instead).
      if (!inv || inv.transactionId !== t.id || t.version === 1) throw new AppError('conflict', `${t.ref} is not a matched line.`);
      assertUndoable(t.updatedAt, this.clock.now());
      await this.ledger.rebook(tx, t, '', t.departmentId, `unmatched from ${inv.ref}`);
      await this.patch(tx, t.id, { ledgerCode: '', sourceType: null, sourceId: null });
      await tx.update(invoices).set({ status: 'issued', paidAt: null, transactionId: null, version: inv.version + 1 }).where(eq(invoices.id, inv.id));
      await this.settleOrder(tx, inv, t.id, false);
      await this.record(t, `Unmatched ${t.ref} from ${inv.ref}`);
      return { ref };
    });
  }

  /** Shop orders billed by invoice settle together with their invoice. */
  async settleOrder(tx: Tx, inv: { customer: unknown }, transactionId: string, paid: boolean) {
    const link = (inv.customer as { link?: { type: string; id: string } }).link;
    if (link?.type !== 'order') return;
    await tx
      .update(orders)
      .set(paid ? { paymentStatus: 'paid', paidAt: this.clock.now(), transactionId } : { paymentStatus: 'unpaid', paidAt: null, transactionId: null })
      .where(and(eq(orders.id, link.id), paid ? eq(orders.paymentStatus, 'unpaid') : eq(orders.transactionId, transactionId)));
  }

  categorise(ref: string, input: z.output<typeof categorySchema>, ifMatch?: number) {
    const { ledgerCode, departmentId } = input;
    if (ledgerCode.startsWith('10') || NOT_CATEGORIES.includes(ledgerCode)) throw new AppError('invalid', 'Pick a category.');
    return this.tx.withTx(async (tx) => {
      const t = await this.editable(tx, ref, ifMatch);
      await this.ledger.accountIds(tx, [ledgerCode]);
      await this.ledger.rebook(tx, t, ledgerCode, departmentId, `recategorised ${t.ref}`);
      await this.patch(tx, t.id, { ledgerCode, departmentId, status: 'cleared' });
      await this.record(t, `Booked ${t.ref} to ${ledgerCode}`, { ledgerCode: [t.ledgerCode, ledgerCode] });
      return { ref };
    });
  }

  /** Puts a just-categorised line back to what it was ('' = needs a category again). */
  undoCategorise(ref: string, { ledgerCode, departmentId }: z.output<typeof categoryUndoSchema>) {
    if (ledgerCode.startsWith('10') || NOT_CATEGORIES.includes(ledgerCode)) throw new AppError('invalid', 'Pick a category.');
    return this.tx.withTx(async (tx) => {
      const t = await this.editable(tx, ref);
      assertUndoable(t.updatedAt, this.clock.now());
      await this.ledger.rebook(tx, t, ledgerCode, departmentId, `undid category on ${t.ref}`);
      await this.patch(tx, t.id, { ledgerCode, departmentId, status: ledgerCode ? 'cleared' : 'pending' });
      await this.record(t, `Undid the category on ${t.ref}`, { ledgerCode: [t.ledgerCode, ledgerCode] });
      return { ref };
    });
  }

  /** Pairs the line with its opposite leg on another own account (found within 3 days, or created). */
  markAsTransfer(ref: string, counterAccountId: string) {
    return this.tx.withTx(async (tx) => {
      const t = await this.editable(tx, ref);
      if (counterAccountId === t.accountId) throw new AppError('invalid', 'Pick the other account the money moved to or from.');
      const locked = await this.ledger.lockAccounts(tx, [t.accountId, counterAccountId]);
      const counter = locked.get(counterAccountId)!.account;
      const [opposite] = await tx
        .select()
        .from(transactions)
        .where(
          and(
            eq(transactions.accountId, counterAccountId),
            ne(transactions.status, 'void'),
            isNull(transactions.transferId),
            or(isNull(transactions.sourceType), inArray(transactions.sourceType, FREE_SOURCES)),
            eq(transactions.amount, t.amount),
            ne(transactions.direction, t.direction),
            gte(transactions.date, addDays(t.date, -3)),
            lte(transactions.date, addDays(t.date, 3)),
          ),
        )
        .limit(1)
        .for('update');
      const transferId = uuidv7();
      const values = { ledgerCode: LEDGER.transfer, departmentId: 'finance' as DepartmentId, status: 'cleared' as const, transferId };
      for (const leg of opposite ? [t, opposite] : [t]) {
        await this.ledger.rebook(tx, leg, LEDGER.transfer, 'finance', 'marked as transfer');
        await this.patch(tx, leg.id, values);
      }
      if (!opposite) {
        await this.ledger.moveMoney(tx, {
          accountId: counterAccountId,
          amount: t.amount,
          direction: t.direction === 'in' ? 'out' : 'in',
          ledgerCode: LEDGER.transfer,
          date: t.date,
          memo: t.description,
          source: { type: 'transfer-pair', id: t.id },
          counterparty: locked.get(t.accountId)!.account.name,
          reference: t.reference,
          transferId,
          allowOverdraft: true,
        });
      }
      await this.record(t, `Marked ${t.ref} as a transfer with ${counter.name}`);
      return { counter: counter.name, found: !!opposite };
    });
  }

  undoTransferMark(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(transactions).where(eq(transactions.ref, ref)).for('update');
      const t = found(row, 'Transaction');
      if (!t.transferId || t.sourceType === 'transfer') throw new AppError('conflict', `${t.ref} was not marked as a transfer.`);
      assertUndoable(t.updatedAt, this.clock.now());
      const legs = await tx.select().from(transactions).where(and(eq(transactions.transferId, t.transferId), ne(transactions.status, 'void'))).for('update');
      await this.ledger.lockAccounts(tx, legs.map((l) => l.accountId));
      for (const leg of legs) {
        if (leg.sourceType === 'transfer-pair') await this.ledger.reverse(tx, leg.journalEntryId!, 'transfer mark undone');
        else {
          await this.ledger.rebook(tx, leg, '', leg.departmentId, 'transfer mark undone');
          await this.patch(tx, leg.id, { ledgerCode: '', transferId: null });
        }
      }
      await this.record(t, `Undid the transfer mark on ${t.ref}`);
      return { ref };
    });
  }

  exclude(ref: string) {
    return this.tx.withTx(async (tx) => {
      const t = await this.editable(tx, ref);
      await this.ledger.reverse(tx, t.journalEntryId!, `excluded ${t.ref}`);
      await this.record(t, `Excluded ${t.ref} from the books`, { status: [t.status, 'void'] });
      return { ref };
    });
  }

  private liveParts(tx: Tx, id: string) {
    return tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.sourceType, 'split'), eq(transactions.sourceId, id), ne(transactions.status, 'void')))
      .for('update');
  }

  restore(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(transactions).where(eq(transactions.ref, ref)).for('update');
      const t = found(row, 'Transaction');
      if (t.sourceType && !FREE_SOURCES.includes(t.sourceType)) throw new AppError('conflict', `${t.ref} belongs to a ${t.sourceType}. Change it there.`);
      assertUndoable(t.updatedAt, this.clock.now());
      if ((await this.liveParts(tx, t.id)).length) throw new AppError('conflict', `${t.ref} was split. Undo the split instead.`);
      await this.ledger.restore(tx, t.id);
      await this.record(t, `Restored ${t.ref}`, { status: ['void', 'cleared'] });
      return { ref };
    });
  }

  split(ref: string, { parts }: z.output<typeof splitSchema>) {
    return this.tx.withTx(async (tx) => {
      const t = await this.editable(tx, ref);
      const sum = parts.reduce((s, p) => s + p.amount, 0n);
      if (sum !== t.amount) throw new AppError('invalid', `Split amounts must add up to ${fmt(t.amount)} RWF (currently ${fmt(sum)}).`);
      await this.ledger.reverse(tx, t.journalEntryId!, `split ${t.ref}`);
      const refs: string[] = [];
      for (const [i, p] of parts.entries()) {
        const made = await this.ledger.moveMoney(tx, {
          accountId: t.accountId,
          amount: p.amount,
          direction: t.direction,
          ledgerCode: p.ledgerCode,
          departmentId: p.departmentId,
          date: t.date,
          memo: p.description ?? `${t.description} (${i + 1}/${parts.length})`,
          source: { type: 'split', id: t.id, ref: t.ref },
          counterparty: t.counterparty,
          reference: t.reference,
          method: t.method,
          allowOverdraft: true,
        });
        refs.push(made.ref);
      }
      await this.record(t, `Split ${t.ref} into ${parts.length} parts`);
      return { refs };
    });
  }

  undoSplit(ref: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(transactions).where(eq(transactions.ref, ref)).for('update');
      const t = found(row, 'Transaction');
      const parts = await this.liveParts(tx, t.id);
      if (!parts.length) throw new AppError('conflict', `${t.ref} is not split.`);
      assertUndoable(t.updatedAt, this.clock.now());
      // Restore first so reversing the parts never dips the balance.
      await this.ledger.restore(tx, t.id);
      for (const p of parts) await this.ledger.reverse(tx, p.journalEntryId!, `split of ${t.ref} undone`);
      await this.record(t, `Undid the split of ${t.ref}`);
      return { ref };
    });
  }
}
