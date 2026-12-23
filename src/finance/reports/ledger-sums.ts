import { and, eq, gte, lte, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { journalEntries, journalLines, ledgerAccounts } from '../../database/schema/finance.js';
import type { DepartmentId } from '../../domain/common.js';

export type LedgerSum = { code: string; name: string; type: 'asset' | 'liability' | 'equity' | 'income' | 'expense'; departmentId: DepartmentId | null; net: bigint };

/** Net debit (debit − credit) per ledger code and department over [from, to]. The basis of every statement. */
export async function ledgerSums(tx: Tx, { from, to, departmentId }: { from?: string; to: string; departmentId?: DepartmentId }): Promise<LedgerSum[]> {
  const rows = await tx
    .select({
      code: ledgerAccounts.code,
      name: ledgerAccounts.name,
      type: ledgerAccounts.type,
      departmentId: journalLines.departmentId,
      net: sql<string>`sum(${journalLines.debit} - ${journalLines.credit})`,
    })
    .from(journalLines)
    .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
    .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.ledgerAccountId))
    .where(and(from ? gte(journalEntries.date, from) : undefined, lte(journalEntries.date, to), departmentId ? eq(journalLines.departmentId, departmentId) : undefined))
    .groupBy(ledgerAccounts.code, ledgerAccounts.name, ledgerAccounts.type, journalLines.departmentId)
    .orderBy(ledgerAccounts.code);
  return rows.map((r) => ({ ...r, net: BigInt(r.net) }));
}
