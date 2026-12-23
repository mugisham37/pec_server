import { Injectable } from '@nestjs/common';
import { and, asc, eq, isNull, ne, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { accountBalances, accounts, journalEntries, ledgerAccounts, transactions } from '../../database/schema/finance.js';
import { TxService } from '../../database/tx.service.js';
import { lastPeriods, periodEnd, periodOf } from '../../domain/dates.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { uuidv7 } from '../../shared/ids.js';
import { CompanyContext } from '../../shared/tenancy.js';
import type { accountSchema, ledgerAccountSchema, transferSchema } from '../finance.schemas.js';
import { checkVersion, fmt, found } from '../finance.shared.js';
import { LEDGER } from '../ledger/accounts.js';
import { LedgerService } from '../ledger/ledger.service.js';

export type AccountRow = typeof accounts.$inferSelect;

/** Bank -> mobile-money wallet costs 1,500 RWF, charged to the sender; every other move is free. */
export const transferFee = (from: { kind: string }, to: { kind: string }) => (from.kind === 'bank' && to.kind === 'momo' ? 1_500n : 0n);

/** Balance at `asOf`: opening balance plus every non-void transaction since the opening date. */
export async function balanceAt(tx: Tx, account: Pick<AccountRow, 'id' | 'openingBalance' | 'openingDate'>, asOf: string): Promise<bigint> {
  if (account.openingDate > asOf) return 0n;
  const [{ sum }] = await tx
    .select({ sum: sql<string>`coalesce(sum(case when ${transactions.direction} = 'in' then ${transactions.amount} else -${transactions.amount} end), 0)` })
    .from(transactions)
    .where(and(eq(transactions.accountId, account.id), ne(transactions.status, 'void'), sql`${transactions.date} between ${account.openingDate} and ${asOf}`));
  return account.openingBalance + BigInt(sum);
}

export const liveAccounts = (tx: Tx) => tx.select().from(accounts).where(isNull(accounts.deletedAt)).orderBy(asc(accounts.createdAt), asc(accounts.id));

export const slugOf = (name: string) =>
  name
    .toLowerCase()
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-|-$/g, '') || 'account';

@Injectable()
export class AccountsService {
  constructor(
    private readonly tx: TxService,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  chart() {
    return this.tx.withTx((tx) => tx.select().from(ledgerAccounts).orderBy(asc(ledgerAccounts.code)));
  }

  createLedgerAccount(input: z.output<typeof ledgerAccountSchema>) {
    const { companyId } = CompanyContext.require();
    if (input.code.startsWith('10')) throw new AppError('invalid', 'Codes 10NN are reserved for bank, MoMo and cash accounts.');
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.insert(ledgerAccounts).values({ ...input, companyId }).onConflictDoNothing().returning();
      if (!row) throw new AppError('conflict', `Account ${input.code} already exists.`);
      await this.audit.record({ action: 'create', entity: 'ledger-account', entityId: row.id, entityRef: row.code, summary: `Added ${row.code} ${row.name}` });
      return row;
    });
  }

  renameLedgerAccount(code: string, name: string, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const [before] = await tx.select().from(ledgerAccounts).where(eq(ledgerAccounts.code, code)).for('update');
      checkVersion(found(before, 'Ledger account').version, ifMatch);
      const [row] = await tx.update(ledgerAccounts).set({ name, version: before.version + 1 }).where(eq(ledgerAccounts.id, before.id)).returning();
      await this.audit.record({ action: 'update', entity: 'ledger-account', entityId: row.id, entityRef: code, summary: `Renamed ${code} to ${name}` });
      return row;
    });
  }

  list() {
    const today = this.clock.today();
    const periods = lastPeriods(6, today);
    return this.tx.withTx(async (tx) => {
      const live = await liveAccounts(tx);
      // One pass: net movement per account and month since its opening date, then running totals in memory.
      const monthly = await tx
        .select({
          accountId: transactions.accountId,
          period: sql<string>`to_char(${transactions.date}, 'YYYY-MM')`,
          net: sql<string>`sum(case when ${transactions.direction} = 'in' then ${transactions.amount} else -${transactions.amount} end)`,
        })
        .from(transactions)
        .innerJoin(accounts, eq(accounts.id, transactions.accountId))
        .where(and(ne(transactions.status, 'void'), sql`${transactions.date} >= ${accounts.openingDate}`, sql`${transactions.date} <= ${today}`))
        .groupBy(transactions.accountId, sql`2`);
      const balances = new Map((await tx.select().from(accountBalances)).map((b) => [b.accountId, b.balance]));
      return live.map((a) => {
        const rows = monthly.filter((m) => m.accountId === a.id);
        const series = periods.map((p) =>
          a.openingDate > (p === periodOf(today) ? today : periodEnd(p))
            ? 0n
            : rows.reduce((sum, m) => (m.period <= p ? sum + BigInt(m.net) : sum), a.openingBalance),
        );
        return { ...a, balance: balances.get(a.id) ?? a.openingBalance, series };
      });
    });
  }

  /** Inserts the account, its balance row, its GL code and the opening entry against 3000. */
  async insert(tx: Tx, input: Omit<typeof accounts.$inferInsert, 'companyId' | 'slug'>) {
    const { companyId, userId } = CompanyContext.require();
    const values = { ...input, companyId, createdBy: userId };
    let slug = slugOf(input.name);
    let [account] = await tx.insert(accounts).values({ ...values, slug }).onConflictDoNothing().returning();
    if (!account) {
      slug = `${slug}-${uuidv7().slice(-6)}`;
      [account] = await tx.insert(accounts).values({ ...values, slug }).returning();
    }
    await tx.insert(accountBalances).values({ companyId, accountId: account.id, balance: account.openingBalance });
    await this.postOpening(tx, account);
    return account;
  }

  /** Replaces the account's opening entry with one for its current opening balance (0 = none). */
  async postOpening(tx: Tx, account: AccountRow) {
    await this.reverseOpening(tx, account.id);
    const amount = account.openingBalance;
    const own = await this.ledger.glCode(tx, account);
    if (amount === 0n) return;
    const abs = amount < 0n ? -amount : amount;
    const [dr, cr] = amount > 0n ? [own, LEDGER.openingEquity] : [LEDGER.openingEquity, own];
    await this.ledger.post(tx, {
      date: account.openingDate,
      memo: `Opening balance – ${account.name}`,
      source: { type: 'account', id: account.id },
      lines: [
        { account: dr, debit: abs },
        { account: cr, credit: abs },
      ],
    });
  }

  async reverseOpening(tx: Tx, accountId: string) {
    const live = await tx
      .select({ id: journalEntries.id })
      .from(journalEntries)
      .where(
        and(
          eq(journalEntries.sourceType, 'account'),
          eq(journalEntries.sourceId, accountId),
          isNull(journalEntries.reversesId),
          sql`not exists (select 1 from finance.journal_entries r where r.reverses_id = ${journalEntries.id})`,
        ),
      );
    for (const e of live) await this.ledger.reverse(tx, e.id, 'opening balance changed');
  }

  create(input: z.output<typeof accountSchema>) {
    return this.tx.withTx(async (tx) => {
      const [same] = await tx.select({ id: accounts.id }).from(accounts).where(and(isNull(accounts.deletedAt), sql`lower(${accounts.name}) = lower(${input.name})`));
      if (same) throw new AppError('conflict', 'This name is already used.');
      const account = await this.insert(tx, input);
      await this.audit.record({
        action: 'create',
        entity: 'account',
        entityId: account.id,
        entityRef: account.slug,
        summary: `Added account ${account.name} (opening ${fmt(account.openingBalance)} RWF)`,
      });
      return { ...account, balance: account.openingBalance };
    });
  }

  /** Two linked legs through 1900, plus the bank fee charged to the sender. */
  transfer(input: z.output<typeof transferSchema>) {
    const { fromAccountId, toAccountId, amount } = input;
    const today = this.clock.today();
    const date = input.date ?? today;
    if (fromAccountId === toAccountId) throw new AppError('invalid', 'Pick two different accounts.');
    if (date > today) throw new AppError('invalid', "Date can't be in the future.");
    return this.tx.withTx(async (tx) => {
      const locked = await this.ledger.lockAccounts(tx, [fromAccountId, toAccountId]);
      const from = locked.get(fromAccountId)!;
      const to = locked.get(toAccountId)!;
      const fee = input.fee ?? transferFee(from.account, to.account);
      if (amount + fee > from.balance) {
        throw new AppError('invalid', `Amount is more than the available ${fmt(from.balance - fee)} RWF${fee ? ` (after the ${fmt(fee)} fee)` : ''}.`);
      }
      const transferId = uuidv7();
      const reference = input.reference || `TRF-${date.slice(0, 4)}-${transferId.slice(-8).toUpperCase()}`;
      const common = { date, reference, departmentId: 'finance', source: { type: 'transfer', id: transferId, ref: reference } };
      const leg = { ...common, amount, memo: input.purpose, ledgerCode: LEDGER.transfer, transferId };
      const out = await this.ledger.moveMoney(tx, { ...leg, accountId: fromAccountId, direction: 'out', counterparty: to.account.name });
      const into = await this.ledger.moveMoney(tx, { ...leg, accountId: toAccountId, direction: 'in', counterparty: from.account.name });
      const charge = fee
        ? await this.ledger.moveMoney(tx, {
            ...common,
            accountId: fromAccountId,
            direction: 'out',
            amount: fee,
            ledgerCode: LEDGER.bankCharges,
            memo: `Transfer fee ${reference}`,
            counterparty: from.account.institution,
          })
        : undefined;
      await this.audit.record({
        action: 'create',
        entity: 'transfer',
        entityId: transferId,
        entityRef: reference,
        summary: `Moved ${fmt(amount)} RWF from ${from.account.name} to ${to.account.name}`,
      });
      return { transferId, reference, fee, transactions: [out.ref, into.ref, ...(charge ? [charge.ref] : [])] };
    });
  }

  /** Voids both legs and the fee by reversal. */
  reverseTransfer(transferId: string) {
    return this.tx.withTx(async (tx) => {
      const legs = await tx
        .select()
        .from(transactions)
        .where(and(eq(transactions.sourceType, 'transfer'), or(eq(transactions.sourceId, transferId), eq(transactions.transferId, transferId))));
      if (!legs.length) throw new AppError('not-found', 'Transfer not found.');
      const live = legs.filter((l) => l.status !== 'void');
      if (!live.length) throw new AppError('conflict', 'This transfer was already reversed.');
      await this.ledger.lockAccounts(tx, live.map((l) => l.accountId));
      for (const leg of live) await this.ledger.reverse(tx, leg.journalEntryId!, `transfer ${leg.reference}`);
      await this.audit.record({ action: 'update', entity: 'transfer', entityId: transferId, entityRef: legs[0].reference, summary: `Reversed transfer ${legs[0].reference}` });
      return { transferId };
    });
  }
}
