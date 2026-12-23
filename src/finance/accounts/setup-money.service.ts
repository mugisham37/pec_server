import { Injectable } from '@nestjs/common';
import { and, eq, isNotNull, isNull, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { accountBalances, accounts, transactions } from '../../database/schema/finance.js';
import { companyProfile } from '../../database/schema/org.js';
import { TxService } from '../../database/tx.service.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { AppError } from '../../shared/errors.js';
import type { setupAccountSchema } from '../finance.schemas.js';
import { checkVersion, fmt, found } from '../finance.shared.js';
import { AccountsService, type AccountRow } from './accounts.service.js';

export type SetupAccount = z.output<typeof setupAccountSchema>;

/** S59 step "money": the first validation error, if any. */
export function setupAccountError(v: SetupAccount, otherNames: string[]): string | undefined {
  const name = v.name.trim();
  if (!name) return 'Give the account a name';
  if (otherNames.some((n) => n.trim().toLowerCase() === name.toLowerCase())) return 'This name is already used';
  const n = v.number.replace(/\s/g, '');
  if (v.kind === 'bank' && !/^[\d-]{6,20}$/.test(n)) return 'Bank account numbers are 6–20 digits and dashes';
  if (v.kind === 'momo' && n && !/^0?7\d{8}$/.test(n) && !/^\d{4,8}$/.test(n)) return 'MoMo numbers are Rwandan: 07X XXX XXXX, or a merchant code';
  if (v.openingBalance < 0n && !(v.kind === 'bank' && v.overdrawn)) return "Opening balance can't be negative";
  return undefined;
}

@Injectable()
export class SetupMoneyService {
  constructor(
    private readonly tx: TxService,
    private readonly accountsService: AccountsService,
    private readonly audit: AuditService,
  ) {}

  /** Adds or edits a money account; its opening balance is dated the books start. */
  save(input: SetupAccount, id?: string, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(accounts).where(isNull(accounts.deletedAt));
      const error = setupAccountError(input, rows.filter((a) => a.id !== id).map((a) => a.name));
      if (error) throw new AppError('invalid', error);
      const [company] = await tx.select({ booksStart: companyProfile.booksStart }).from(companyProfile);
      const booksStart = company?.booksStart;
      if (!booksStart) throw new AppError('invalid', 'Set the books start date in step 1 first.');
      const fields = {
        name: input.name,
        kind: input.kind,
        numberMasked: input.number,
        institution: input.institution || (input.kind === 'cash' ? 'Cash box' : input.kind === 'momo' ? 'Mobile money' : input.name.split(/\s[–-]\s/)[0]),
        openingBalance: input.openingBalance,
      };
      let account: AccountRow;
      if (id) {
        const before = (await this.lock(tx, id)).account;
        checkVersion(before.version, ifMatch);
        const openingDate = (await this.hasTransactions(tx, id)) ? before.openingDate : booksStart;
        [account] = await tx.update(accounts).set({ ...fields, openingDate, version: before.version + 1 }).where(eq(accounts.id, id)).returning();
        await tx
          .update(accountBalances)
          .set({ balance: sql`${accountBalances.balance} + ${fields.openingBalance - before.openingBalance}` })
          .where(eq(accountBalances.accountId, id));
        if (fields.openingBalance !== before.openingBalance || openingDate !== before.openingDate) await this.accountsService.postOpening(tx, account);
      } else account = await this.accountsService.insert(tx, { ...fields, openingDate: booksStart });
      await this.audit.record({
        action: id ? 'update' : 'create',
        module: 'accounts',
        risk: 'medium',
        entity: 'account',
        entityId: account.id,
        entityRef: account.name,
        summary: `${id ? 'Updated' : 'Added'} ${account.name} · opening ${fmt(account.openingBalance)} RWF to Opening balance equity`,
      });
      return account;
    });
  }

  private async lock(tx: Tx, id: string) {
    const [account] = await tx.select().from(accounts).where(and(eq(accounts.id, id), isNull(accounts.deletedAt))).for('update');
    found(account, 'Account');
    await tx.select().from(accountBalances).where(eq(accountBalances.accountId, id)).for('update');
    return { account };
  }

  private async hasTransactions(tx: Tx, accountId: string) {
    const [row] = await tx.select({ id: transactions.id }).from(transactions).where(eq(transactions.accountId, accountId)).limit(1);
    return !!row;
  }

  remove(id: string) {
    return this.tx.withTx(async (tx) => {
      const { account } = await this.lock(tx, id);
      if (await this.hasTransactions(tx, id)) throw new AppError('conflict', `${account.name} has transactions and can't be removed.`);
      await this.accountsService.reverseOpening(tx, id);
      await tx.update(accounts).set({ deletedAt: new Date(), version: account.version + 1 }).where(eq(accounts.id, id));
      await this.audit.record({ action: 'delete', module: 'accounts', entity: 'account', entityId: id, entityRef: account.name, summary: `Removed ${account.name}` });
      return account;
    });
  }

  restore(id: string) {
    return this.tx.withTx(async (tx) => {
      const [before] = await tx.select().from(accounts).where(and(eq(accounts.id, id), isNotNull(accounts.deletedAt))).for('update');
      found(before, 'Removed account');
      const [account] = await tx.update(accounts).set({ deletedAt: null, version: before.version + 1 }).where(eq(accounts.id, id)).returning();
      await this.accountsService.postOpening(tx, account);
      await this.audit.record({ action: 'create', module: 'accounts', entity: 'account', entityId: id, entityRef: account.name, summary: `Restored ${account.name}` });
      return account;
    });
  }
}
