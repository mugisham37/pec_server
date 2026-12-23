import { Injectable } from '@nestjs/common';
import { and, asc, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import {
  accountBalances,
  accounts,
  bankStatementLines,
  journalEntries,
  journalLines,
  ledgerAccounts,
  monthCloses,
  transactions,
} from '../../database/schema/finance.js';
import type { DepartmentId, PaymentMethod } from '../../domain/common.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { NumberingService } from '../../shared/numbering/numbering.service.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { CHART, LEDGER } from './accounts.js';

export type JournalSource = { type: string; id: string; ref?: string };
export type JournalLine = {
  /** Ledger account code, see accounts.ts. */
  account: string;
  debit?: bigint;
  credit?: bigint;
  departmentId?: string | null;
  partyId?: string | null;
};
export type JournalEntry = { date: string; memo: string; source: JournalSource; lines: JournalLine[] };

export type MoneyMovement = {
  accountId: string;
  amount: bigint;
  direction: 'in' | 'out';
  /** The other side of the entry. '' books to suspense ("needs category"). */
  ledgerCode: string;
  date: string;
  memo: string;
  source: JournalSource;
  // Optional detail for the Finance transaction list.
  departmentId?: string | null;
  partyId?: string | null;
  counterparty?: string;
  reference?: string;
  method?: PaymentMethod;
  transferId?: string;
  /** Category shown on the transaction when it differs from the journal side (e.g. a bill payment hits AP). */
  category?: string;
  status?: 'cleared' | 'pending';
  /** Only for facts that already happened at the bank (statement lines, imports). */
  allowOverdraft?: boolean;
};

const fmt = (n: bigint) => n.toLocaleString('en-US');

/** The only way to write to the ledger. Every method runs inside the caller's transaction. */
@Injectable()
export class LedgerService {
  constructor(
    private readonly clock: Clock,
    private readonly numbering: NumberingService,
  ) {}

  /** Throws 409 when the month of `date` is locked. Holds a shared lock so a concurrent month lock waits. */
  async assertOpen(tx: Tx, date: string): Promise<void> {
    const { companyId } = CompanyContext.require();
    const period = date.slice(0, 7);
    await tx.execute(sql`select pg_advisory_xact_lock_shared(hashtextextended(${`period:${companyId}:${period}`}, 0))`);
    if (await this.isLocked(tx, date)) throw new AppError('conflict', `${period} is locked. Changes need the CEO to reopen it.`);
  }

  async isLocked(tx: Tx, date: string): Promise<boolean> {
    const [row] = await tx
      .select({ status: monthCloses.status })
      .from(monthCloses)
      .where(eq(monthCloses.period, date.slice(0, 7)));
    return row?.status === 'locked';
  }

  async post(tx: Tx, e: JournalEntry): Promise<{ entryId: string }> {
    return this.write(tx, e);
  }

  private async write(tx: Tx, e: JournalEntry, reversesId?: string): Promise<{ entryId: string }> {
    const { companyId, userId } = CompanyContext.require();
    const lines = e.lines.filter((l) => (l.debit ?? 0n) !== 0n || (l.credit ?? 0n) !== 0n);
    let debit = 0n;
    let credit = 0n;
    for (const l of lines) {
      const d = l.debit ?? 0n;
      const c = l.credit ?? 0n;
      if (d < 0n || c < 0n || (d !== 0n && c !== 0n)) throw new AppError('invalid', 'A journal line is one positive side.');
      debit += d;
      credit += c;
    }
    if (lines.length < 2 || debit !== credit) throw new AppError('invalid', `Journal entry is not balanced (${fmt(debit)} / ${fmt(credit)}).`);
    await this.assertOpen(tx, e.date);
    const ids = await this.accountIds(tx, lines.map((l) => l.account));
    const entryId = uuidv7();
    await tx.insert(journalEntries).values({
      id: entryId,
      companyId,
      createdBy: userId,
      ref: `JE-${entryId}`,
      date: e.date,
      memo: e.memo,
      sourceType: e.source.type,
      sourceId: e.source.id,
      reversesId,
    });
    await tx.insert(journalLines).values(
      lines.map((l) => ({
        companyId,
        createdBy: userId,
        entryId,
        ledgerAccountId: ids.get(l.account)!,
        departmentId: (l.departmentId ?? null) as DepartmentId | null,
        partyId: l.partyId ?? null,
        debit: l.debit ?? 0n,
        credit: l.credit ?? 0n,
      })),
    );
    return { entryId };
  }

  /** Ledger account ids by code; standard chart accounts are created on first use. */
  async accountIds(tx: Tx, codes: string[]): Promise<Map<string, string>> {
    const { companyId } = CompanyContext.require();
    const wanted = [...new Set(codes)];
    const find = () => tx.select({ id: ledgerAccounts.id, code: ledgerAccounts.code }).from(ledgerAccounts).where(inArray(ledgerAccounts.code, wanted));
    let rows = await find();
    const missing = CHART.filter((a) => wanted.includes(a.code) && !rows.some((r) => r.code === a.code));
    if (missing.length) {
      await tx.insert(ledgerAccounts).values(missing.map((a) => ({ ...a, companyId }))).onConflictDoNothing();
      rows = await find();
    }
    const map = new Map(rows.map((r) => [r.code, r.id]));
    const unknown = wanted.find((c) => !map.has(c));
    if (unknown !== undefined) throw new AppError('invalid', `Unknown ledger account "${unknown}".`);
    return map;
  }

  /**
   * Locks the balance rows (in id order, so two transfers cannot deadlock) until the transaction ends.
   * Returns account + balance by account id.
   */
  async lockAccounts(tx: Tx, accountIds: string[]) {
    const { companyId } = CompanyContext.require();
    const out = new Map<string, { account: typeof accounts.$inferSelect; balance: bigint }>();
    for (const id of [...new Set(accountIds)].sort()) {
      const [account] = await tx.select().from(accounts).where(eq(accounts.id, id));
      if (!account || account.deletedAt) throw new AppError('not-found', 'Account not found.');
      const lock = () => tx.select().from(accountBalances).where(eq(accountBalances.accountId, id)).for('update');
      let [row] = await lock();
      if (!row) {
        await tx.insert(accountBalances).values({ companyId, accountId: id, balance: account.openingBalance }).onConflictDoNothing();
        [row] = await lock();
      }
      out.set(id, { account, balance: row.balance });
    }
    return out;
  }

  private async adjustBalance(tx: Tx, accountId: string, delta: bigint) {
    await tx
      .update(accountBalances)
      .set({ balance: sql`${accountBalances.balance} + ${delta}` })
      .where(eq(accountBalances.accountId, accountId));
  }

  /** The money account's own GL code; creates one (10NN) for an account that has none. */
  async glCode(tx: Tx, account: typeof accounts.$inferSelect): Promise<string> {
    const { companyId } = CompanyContext.require();
    if (account.ledgerAccountId) {
      const [row] = await tx.select({ code: ledgerAccounts.code }).from(ledgerAccounts).where(eq(ledgerAccounts.id, account.ledgerAccountId));
      return row.code;
    }
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`gl:${companyId}`}, 0))`);
    const [fresh] = await tx.select().from(accounts).where(eq(accounts.id, account.id));
    if (fresh.ledgerAccountId) return this.glCode(tx, fresh);
    const [{ max }] = await tx
      .select({ max: sql<number>`coalesce(max(${ledgerAccounts.code}::int), 1000)`.mapWith(Number) })
      .from(ledgerAccounts)
      .where(sql`${ledgerAccounts.code} ~ '^10[0-9]{2}$'`);
    const code = String(max + 1);
    const [gl] = await tx.insert(ledgerAccounts).values({ companyId, code, name: account.name, type: 'asset' }).returning();
    await tx.update(accounts).set({ ledgerAccountId: gl.id }).where(eq(accounts.id, account.id));
    return code;
  }

  /** Money in or out of a bank/MoMo/cash account: balance, transaction row and journal together. */
  async moveMoney(tx: Tx, m: MoneyMovement): Promise<{ entryId: string; transactionId: string; ref: string }> {
    const { companyId, userId } = CompanyContext.require();
    if (m.amount <= 0n) throw new AppError('invalid', 'Amount must be greater than 0.');
    const { account, balance } = (await this.lockAccounts(tx, [m.accountId])).get(m.accountId)!;
    if (m.date < account.openingDate) throw new AppError('invalid', `${account.name} starts on ${account.openingDate}.`);
    const delta = m.direction === 'in' ? m.amount : -m.amount;
    if (delta < 0n && balance + delta < 0n && !m.allowOverdraft) {
      throw new AppError('invalid', `Insufficient funds in ${account.name} (${fmt(balance)}). Choose another account.`);
    }
    const own = await this.glCode(tx, account);
    const other = m.ledgerCode || LEDGER.suspense;
    const departmentId = (m.departmentId ?? 'finance') as DepartmentId;
    const side = { departmentId, partyId: m.partyId };
    const [dr, cr] = m.direction === 'in' ? [own, other] : [other, own];
    const { entryId } = await this.post(tx, {
      date: m.date,
      memo: m.memo,
      source: m.source,
      lines: [
        { ...side, account: dr, debit: m.amount },
        { ...side, account: cr, credit: m.amount },
      ],
    });
    const transactionId = uuidv7();
    const ref = await this.numbering.next(tx, companyId, 'transaction');
    await tx.insert(transactions).values({
      id: transactionId,
      companyId,
      createdBy: userId,
      ref,
      date: m.date,
      amount: m.amount,
      direction: m.direction,
      accountId: m.accountId,
      ledgerCode: m.category ?? m.ledgerCode,
      departmentId,
      method: m.method ?? (account.kind === 'momo' ? 'momo' : account.kind === 'cash' ? 'cash' : 'bank'),
      description: m.memo,
      counterparty: m.counterparty ?? '',
      reference: m.reference ?? m.source.ref ?? '',
      status: m.status ?? 'cleared',
      sourceType: m.source.type,
      sourceId: m.source.id,
      transferId: m.transferId,
      journalEntryId: entryId,
    });
    await this.adjustBalance(tx, m.accountId, delta);
    return { entryId, transactionId, ref };
  }

  /**
   * Posts the mirror entry. When the entry moved money, the transaction is voided and the balance restored
   * (refused in a locked month). Otherwise a locked original date is reversed today.
   */
  async reverse(tx: Tx, entryId: string, reason: string): Promise<{ entryId: string }> {
    const [entry] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entryId));
    if (!entry) throw new AppError('not-found', 'Journal entry not found.');
    const money = await tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.journalEntryId, entryId), ne(transactions.status, 'void')))
      .orderBy(asc(transactions.accountId));
    if (money.length) await this.lockAccounts(tx, money.map((t) => t.accountId));
    for (const t of money) await this.assertOpen(tx, t.date);
    const date = (await this.isLocked(tx, entry.date)) ? this.clock.today() : entry.date;
    const result = await this.mirror(tx, entry, date, reason);
    for (const t of money) {
      // Re-read under the balance lock: another request may have voided it meanwhile.
      const voided = await tx
        .update(transactions)
        .set({ status: 'void', version: sql`${transactions.version} + 1` })
        .where(and(eq(transactions.id, t.id), ne(transactions.status, 'void')))
        .returning({ id: transactions.id });
      if (!voided.length) continue;
      await this.adjustBalance(tx, t.accountId, t.direction === 'in' ? -t.amount : t.amount);
      await tx.update(bankStatementLines).set({ matchedTransactionId: null }).where(eq(bankStatementLines.matchedTransactionId, t.id));
    }
    return result;
  }

  /** Undo of a void: books the voided transaction again with a new entry and restores the balance. */
  async restore(tx: Tx, transactionId: string): Promise<void> {
    const [t] = await tx.select().from(transactions).where(eq(transactions.id, transactionId));
    if (!t) throw new AppError('not-found', 'Transaction not found.');
    await this.lockAccounts(tx, [t.accountId]);
    const [claimed] = await tx
      .update(transactions)
      .set({ status: 'cleared', version: sql`${transactions.version} + 1` })
      .where(and(eq(transactions.id, t.id), eq(transactions.status, 'void')))
      .returning({ id: transactions.id });
    if (!claimed) throw new AppError('conflict', `${t.ref} is not excluded.`);
    await this.repost(tx, t, t.ledgerCode, t.departmentId);
    await this.adjustBalance(tx, t.accountId, t.direction === 'in' ? t.amount : -t.amount);
  }

  /**
   * Same money, different other side (categorise, match, mark as transfer): reverses the old entry and
   * posts a new one. The caller updates the transaction's category/source fields.
   */
  async rebook(tx: Tx, t: typeof transactions.$inferSelect, code: string, departmentId: DepartmentId, reason: string): Promise<void> {
    await this.assertOpen(tx, t.date);
    const [current] = await tx.select({ entryId: transactions.journalEntryId }).from(transactions).where(eq(transactions.id, t.id));
    if (current?.entryId) await this.mirrorOnly(tx, current.entryId, reason);
    await this.repost(tx, t, code, departmentId);
  }

  /** New entry for a transaction booked against `code`; the previous one must already be reversed. */
  private async repost(tx: Tx, t: typeof transactions.$inferSelect, code: string, departmentId: DepartmentId) {
    const account = (await this.lockAccounts(tx, [t.accountId])).get(t.accountId)!.account;
    const own = await this.glCode(tx, account);
    const other = code || LEDGER.suspense;
    const [dr, cr] = t.direction === 'in' ? [own, other] : [other, own];
    const { entryId } = await this.post(tx, {
      date: t.date,
      memo: t.description,
      source: { type: t.sourceType ?? 'transaction', id: t.sourceId ?? t.id, ref: t.ref },
      lines: [
        { account: dr, debit: t.amount, departmentId },
        { account: cr, credit: t.amount, departmentId },
      ],
    });
    await tx.update(transactions).set({ journalEntryId: entryId }).where(eq(transactions.id, t.id));
  }

  /** Mirror entry only, no balance effect (re-categorising: the money did not move). */
  async mirrorOnly(tx: Tx, entryId: string, reason: string): Promise<{ entryId: string }> {
    const [entry] = await tx.select().from(journalEntries).where(eq(journalEntries.id, entryId));
    if (!entry) throw new AppError('not-found', 'Journal entry not found.');
    return this.mirror(tx, entry, entry.date, reason);
  }

  private async mirror(tx: Tx, entry: typeof journalEntries.$inferSelect, date: string, reason: string) {
    const [done] = await tx.select({ id: journalEntries.id }).from(journalEntries).where(eq(journalEntries.reversesId, entry.id));
    if (done) throw new AppError('conflict', 'This was already reversed.');
    const lines = await tx
      .select({ line: journalLines, code: ledgerAccounts.code })
      .from(journalLines)
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.ledgerAccountId))
      .where(eq(journalLines.entryId, entry.id));
    return this.write(
      tx,
      {
        date,
        memo: `Reversal: ${reason}`,
        source: { type: entry.sourceType ?? 'reversal', id: entry.sourceId ?? entry.id },
        lines: lines.map(({ line, code }) => ({ account: code, debit: line.credit, credit: line.debit, departmentId: line.departmentId, partyId: line.partyId })),
      },
      entry.id,
    );
  }
}
