import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, isNull, lt, ne, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { accounts, bankStatementLines, reconciliations, transactions } from '../../database/schema/finance.js';
import { users } from '../../database/schema/identity.js';
import { paymentIntents } from '../../database/schema/payments.js';
import { statementParsers } from '../../providers/statements.js';
import { TxService } from '../../database/tx.service.js';
import { addDays, daysBetween, periodEnd, periodOf, periodStart } from '../../domain/dates.js';
import { BankFeedAdapter } from '../../shared/adapters/adapters.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { currentUserId } from '../../shared/approvals/actor.js';
import { balanceAt, liveAccounts, type AccountRow } from '../accounts/accounts.service.js';
import type { entrySchema, statementSchema } from '../finance.schemas.js';
import { fmt, found } from '../finance.shared.js';
import { LedgerService } from '../ledger/ledger.service.js';

const signed = (t: { direction: 'in' | 'out'; amount: bigint }) => (t.direction === 'in' ? t.amount : -t.amount);
type StatementLine = { date: string; amount: bigint; description: string };

/** Pairs each bank line with the closest unused book line of the same signed amount within 3 days. */
export function autoMatch(lines: StatementLine[], books: { id: string; date: string; direction: 'in' | 'out'; amount: bigint; refs?: string[] }[]) {
  const used = new Set<string>();
  // First the lines that name a transaction (provider or bank reference), so date guessing can't take it.
  const named = lines.map((l) => {
    const hit = books.find((t) => !used.has(t.id) && signed(t) === l.amount && t.refs?.some((r) => r.length >= 6 && l.description.includes(r)));
    if (hit) used.add(hit.id);
    return hit?.id;
  });
  return lines.map((l, i) => {
    if (named[i]) return named[i];
    const best = books
      .filter((t) => !used.has(t.id) && signed(t) === l.amount && Math.abs(daysBetween(l.date, t.date)) <= 3)
      .sort((a, b) => Math.abs(daysBetween(l.date, a.date)) - Math.abs(daysBetween(l.date, b.date)))[0];
    if (best) used.add(best.id);
    return best?.id;
  });
}

@Injectable()
export class ReconciliationService {
  constructor(
    private readonly tx: TxService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly feed: BankFeedAdapter,
    private readonly clock: Clock,
  ) {}

  private monthLines(tx: Tx, accountId: string, period: string) {
    return tx
      .select()
      .from(bankStatementLines)
      .where(and(eq(bankStatementLines.accountId, accountId), sql`${bankStatementLines.date} between ${periodStart(period)} and ${periodEnd(period)}`))
      .orderBy(asc(bankStatementLines.date), asc(bankStatementLines.id));
  }

  private async rec(tx: Tx, accountId: string, period: string) {
    const [row] = await tx.select().from(reconciliations).where(and(eq(reconciliations.accountId, accountId), eq(reconciliations.period, period))).for('update');
    return row;
  }

  list() {
    const today = this.clock.today();
    const period = periodOf(today);
    return this.tx.withTx(async (tx) => {
      const out = [];
      for (const account of (await liveAccounts(tx)).filter((a) => a.kind !== 'cash')) {
        const [rec] = await tx.select().from(reconciliations).where(and(eq(reconciliations.accountId, account.id), eq(reconciliations.period, period)));
        const [last] = await tx
          .select()
          .from(reconciliations)
          .where(and(eq(reconciliations.accountId, account.id), eq(reconciliations.status, 'reconciled')))
          .orderBy(desc(reconciliations.period))
          .limit(1);
        const lines = await this.monthLines(tx, account.id, period);
        out.push({ account, rec, last, lines: lines.length, unmatched: lines.filter((l) => !l.matchedTransactionId).length, balance: await balanceAt(tx, account, today) });
      }
      return out;
    });
  }

  /** Difference = statement closing + book lines not yet on the statement − books balance; 0 means reconciled. */
  private async compute(tx: Tx, account: AccountRow, period: string) {
    const [rec] = await tx.select().from(reconciliations).where(and(eq(reconciliations.accountId, account.id), eq(reconciliations.period, period)));
    const lines = await this.monthLines(tx, account.id, period);
    if (!lines.length) return { account, rec, lines, empty: true as const };
    const start = periodStart(period);
    const end = lines.at(-1)!.date;
    const books = await tx
      .select()
      .from(transactions)
      .where(and(eq(transactions.accountId, account.id), ne(transactions.status, 'void'), sql`${transactions.date} between ${start} and ${end}`))
      .orderBy(asc(transactions.date), asc(transactions.ref));
    const matched = new Set(lines.map((l) => l.matchedTransactionId));
    const unmatchedBank = lines.filter((l) => !l.matchedTransactionId);
    const outstanding = books.filter((t) => !matched.has(t.id));
    const closing = rec?.statementClosing ?? 0n;
    const outstandingSum = outstanding.reduce((s, t) => s + signed(t), 0n);
    const adjusted = closing + outstandingSum;
    const booksBalance = await balanceAt(tx, account, end);
    const suggestions = Object.fromEntries(
      unmatchedBank.map((l) => [
        l.id,
        outstanding
          .filter((t) => signed(t) === l.amount)
          .sort((a, b) => Math.abs(daysBetween(l.date, a.date)) - Math.abs(daysBetween(l.date, b.date)))
          .slice(0, 3)
          .map((t) => t.id),
      ]),
    );
    return {
      account,
      rec,
      lines,
      empty: false as const,
      start,
      end,
      books,
      unmatchedBank,
      outstanding,
      suggestions,
      matched: lines.length - unmatchedBank.length,
      closing,
      outstandingSum,
      adjusted,
      booksBalance,
      difference: adjusted - booksBalance,
    };
  }

  workspace(slug: string, period: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(accounts).where(and(eq(accounts.slug, slug), isNull(accounts.deletedAt)));
      const account = found(row, 'Account');
      const [last] = await tx
        .select({ rec: reconciliations, by: users.name })
        .from(reconciliations)
        .leftJoin(users, eq(users.id, reconciliations.reconciledById))
        .where(and(eq(reconciliations.accountId, account.id), eq(reconciliations.status, 'reconciled'), lt(reconciliations.period, period)))
        .orderBy(desc(reconciliations.period))
        .limit(1);
      return { ...(await this.compute(tx, account, period)), lastDone: last?.rec, lastBy: last?.by ?? undefined };
    });
  }

  /** The line, refusing a finished reconciliation. */
  private async openLine(tx: Tx, lineId: string) {
    const [row] = await tx.select().from(bankStatementLines).where(eq(bankStatementLines.id, lineId)).for('update');
    const line = found(row, 'Statement line');
    if ((await this.rec(tx, line.accountId, periodOf(line.date)))?.status === 'reconciled') throw new AppError('conflict', 'This reconciliation is finished and locked.');
    return line;
  }

  private record(action: 'create' | 'update', entityId: string, entityRef: string, summary: string) {
    return this.audit.record({ action, entity: 'reconciliation', entityId, entityRef, summary });
  }

  match(lineId: string, txId: string) {
    return this.tx.withTx(async (tx) => {
      const line = await this.openLine(tx, lineId);
      const [row] = await tx.select().from(transactions).where(eq(transactions.id, txId)).for('update');
      const t = found(row, 'Transaction');
      if (t.accountId !== line.accountId || t.status === 'void') throw new AppError('invalid', 'Pick a live line of the same account.');
      if (line.matchedTransactionId) throw new AppError('conflict', 'This line is already matched.');
      const diff = signed(t) - line.amount;
      if (diff !== 0n) throw new AppError('invalid', `Matched amounts differ by ${fmt(diff < 0n ? -diff : diff)} RWF — create an adjustment or pick other lines.`);
      const [taken] = await tx.select({ id: bankStatementLines.id }).from(bankStatementLines).where(eq(bankStatementLines.matchedTransactionId, txId));
      if (taken) throw new AppError('conflict', `${t.ref} is already matched to another bank line.`);
      await tx.update(bankStatementLines).set({ matchedTransactionId: txId }).where(eq(bankStatementLines.id, lineId));
      await this.record('update', lineId, t.ref, `Matched ${t.ref} to a bank line`);
      return { lineId, txId };
    });
  }

  unmatch(lineId: string) {
    return this.tx.withTx(async (tx) => {
      const line = await this.openLine(tx, lineId);
      await tx.update(bankStatementLines).set({ matchedTransactionId: null }).where(eq(bankStatementLines.id, lineId));
      await this.record('update', lineId, line.description, 'Unmatched a bank line');
      return { lineId };
    });
  }

  /** Books a bank-only line (interest, charges) and matches it in one step. */
  createEntry(lineId: string, input: z.output<typeof entrySchema>) {
    return this.tx.withTx(async (tx) => {
      const line = await this.openLine(tx, lineId);
      if (line.matchedTransactionId) throw new AppError('conflict', 'This line is already matched.');
      const locked = (await this.ledger.lockAccounts(tx, [line.accountId])).get(line.accountId)!;
      const made = await this.ledger.moveMoney(tx, {
        accountId: line.accountId,
        amount: line.amount < 0n ? -line.amount : line.amount,
        direction: line.amount > 0n ? 'in' : 'out',
        ledgerCode: input.ledgerCode,
        departmentId: input.departmentId,
        date: line.date,
        memo: line.description,
        source: { type: 'statement', id: line.id },
        counterparty: locked.account.institution,
        reference: `STMT-${line.id.slice(-8)}`.toUpperCase(),
        method: 'bank',
        allowOverdraft: true,
      });
      await tx.update(bankStatementLines).set({ matchedTransactionId: made.transactionId }).where(eq(bankStatementLines.id, lineId));
      await this.record('create', lineId, made.ref, `Created ${made.ref} from a bank line and matched it`);
      return { ref: made.ref };
    });
  }

  undoEntry(lineId: string) {
    return this.tx.withTx(async (tx) => {
      await this.openLine(tx, lineId);
      const [t] = await tx
        .select()
        .from(transactions)
        .where(and(eq(transactions.sourceType, 'statement'), eq(transactions.sourceId, lineId), ne(transactions.status, 'void')))
        .for('update');
      if (!t) throw new AppError('conflict', 'No entry was created from this line.');
      await this.ledger.reverse(tx, t.journalEntryId!, `undo entry from bank line`);
      await this.record('update', lineId, t.ref, `Removed ${t.ref} created from a bank line`);
      return { lineId };
    });
  }

  async importStatement(accountId: string, input: z.output<typeof statementSchema>) {
    const { period } = input;
    const start = periodStart(period);
    const yesterday = addDays(this.clock.today(), -1);
    let lines = input.lines ?? (input.file && statementParsers[input.file.format].parse(input.file.content));
    if (!lines) {
      const [account] = await this.tx.withTx((tx) => tx.select().from(accounts).where(eq(accounts.id, accountId)));
      // Outside provider: called between transactions.
      const feed = await this.feed.fetch(found(account, 'Account').numberMasked, start, periodEnd(period) < yesterday ? periodEnd(period) : yesterday);
      lines = feed.map((f) => ({ date: f.date, amount: f.direction === 'in' ? f.amount : -f.amount, description: f.description }));
    }
    if (!lines.length) throw new AppError('invalid', 'The statement has no lines.');
    if (lines.some((l) => periodOf(l.date) !== period || l.amount === 0n)) throw new AppError('invalid', `Every line needs an amount and a date in ${period}.`);
    const rows = [...lines].sort((a, b) => a.date.localeCompare(b.date));
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      // Locks the account so the same month cannot be imported twice at once.
      const account = (await this.ledger.lockAccounts(tx, [accountId])).get(accountId)!.account;
      if ((await this.monthLines(tx, accountId, period)).length) {
        throw new AppError('conflict', `This statement overlaps ${period} already imported — lines would be duplicated.`);
      }
      const books = await tx
        .select()
        .from(transactions)
        .where(and(eq(transactions.accountId, accountId), ne(transactions.status, 'void'), sql`${transactions.date} between ${addDays(start, -3)} and ${addDays(periodEnd(period), 3)}`));
      const taken = books.length
        ? await tx.select({ id: bankStatementLines.matchedTransactionId }).from(bankStatementLines).where(inArray(bankStatementLines.matchedTransactionId, books.map((b) => b.id)))
        : [];
      // Statements carry the provider's reference; the books carry ours. Payment intents know both.
      const intents = await tx
        .select({ providerRef: paymentIntents.providerRef, metadata: paymentIntents.metadata })
        .from(paymentIntents)
        .where(and(eq(paymentIntents.accountId, accountId), eq(paymentIntents.status, 'succeeded')));
      const provider = new Map(intents.map((i) => [i.metadata.reference, i.providerRef]));
      const matches = autoMatch(
        rows,
        books.filter((b) => !taken.some((t) => t.id === b.id)).map((b) => ({ ...b, refs: [b.reference, provider.get(b.reference)].filter((r): r is string => !!r) })),
      );
      const seen = new Map<string, number>();
      await tx.insert(bankStatementLines).values(
        rows.map((l, i) => {
          const key = `${l.date}|${l.amount}|${l.description}`;
          const seq = seen.get(key) ?? 0;
          seen.set(key, seq + 1);
          return { ...l, seq, companyId, createdBy: userId, accountId, matchedTransactionId: matches[i] };
        }),
      );
      const statementClosing = input.statementClosing ?? (await balanceAt(tx, account, rows.at(-1)!.date));
      await tx
        .insert(reconciliations)
        .values({ companyId, createdBy: userId, accountId, period, statementClosing })
        .onConflictDoUpdate({ target: [reconciliations.accountId, reconciliations.period], set: { statementClosing, updatedAt: new Date() } });
      await this.record('create', accountId, `${account.slug}/${period}`, `Imported ${rows.length} statement lines for ${account.name}`);
      return { lines: rows.length, matched: matches.filter(Boolean).length };
    });
  }

  finish(accountId: string, period: string) {
    const userId = currentUserId();
    return this.tx.withTx(async (tx) => {
      const account = (await this.ledger.lockAccounts(tx, [accountId])).get(accountId)!.account;
      const w = await this.compute(tx, account, period);
      if (w.empty) throw new AppError('invalid', 'Import a statement first.');
      if (w.difference !== 0n) throw new AppError('conflict', `Difference must be 0 (currently ${fmt(w.difference)}).`);
      if (w.unmatchedBank.length) throw new AppError('conflict', `${w.unmatchedBank.length} bank lines still need a match.`);
      await tx
        .update(reconciliations)
        .set({ status: 'reconciled', reconciledById: userId })
        .where(and(eq(reconciliations.accountId, accountId), eq(reconciliations.period, period)));
      await this.record('update', accountId, `${account.name} ${period}`, `Finished reconciliation of ${account.name} to ${w.end}`);
      return { period, status: 'reconciled' };
    });
  }
}
