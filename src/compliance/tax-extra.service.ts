import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, like, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { properties } from '../database/schema/real-estate.js';
import type { propertyTaxSchema } from './compliance.schemas.js';
import { journalEntries, journalLines, ledgerAccounts } from '../database/schema/finance.js';
import { propertyTaxes, taxReturns, whtCertificates } from '../database/schema/compliance.js';
import { TxService } from '../database/tx.service.js';
import type { Tx } from '../database/database.module.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { citProvision } from './cit.rules.js';
import { DEFAULT_OBLIGATIONS, sourceUuid } from './tax.rules.js';
import { CompanyContext } from '../shared/tenancy.js';

const CIT_RATE_BPS = DEFAULT_OBLIGATIONS.find((o) => o.type === 'cit')!.rateBps!;

/** Corporate income tax provision and the withholding certificate register. */
@Injectable()
export class TaxExtraService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly ledger: LedgerService,
    private readonly clock: Clock,
  ) {}

  certificates() {
    return this.tx.withTx(async (tx) => ({ items: await tx.select().from(whtCertificates).orderBy(desc(whtCertificates.issuedAt)).limit(500) }));
  }

  /** Every property with its district, and the year's assessment if there is one. */
  propertyRegister(year: number) {
    return this.tx.withTx(async (tx) => ({
      items: await tx
        .select({ propertyId: properties.id, name: properties.name, district: properties.district, sector: properties.sector, assessedValue: propertyTaxes.assessedValue, rateBps: propertyTaxes.rateBps, amount: propertyTaxes.amount, dueDate: propertyTaxes.dueDate, paidAt: propertyTaxes.paidAt, reference: propertyTaxes.reference })
        .from(properties)
        .leftJoin(propertyTaxes, and(eq(propertyTaxes.propertyId, properties.id), eq(propertyTaxes.year, year)))
        .orderBy(asc(properties.district), asc(properties.name)),
    }));
  }

  /** The record only; the money leaves through a bill or a requisition. */
  saveProperty(input: z.output<typeof propertyTaxSchema>) {
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const [p] = await tx.select({ name: properties.name }).from(properties).where(eq(properties.id, input.propertyId));
      if (!p) throw new AppError('not-found', 'Property not found.');
      const amount = (input.assessedValue * BigInt(input.rateBps) + 5_000n) / 10_000n;
      const set = { assessedValue: input.assessedValue, rateBps: input.rateBps, amount, dueDate: input.dueDate, paidAt: input.paidAt ?? null, reference: input.reference ?? null };
      await tx.insert(propertyTaxes).values({ companyId, createdBy: userId, propertyId: input.propertyId, year: input.year, ...set }).onConflictDoUpdate({ target: [propertyTaxes.propertyId, propertyTaxes.year], set });
      await this.audit.record({ action: 'update', entity: 'property', entityId: input.propertyId, entityRef: p.name, summary: `Property tax ${input.year}: ${amount} RWF${input.paidAt ? ', paid' : ''}`, module: 'taxes' });
      return { amount };
    });
  }

  private async figures(tx: Tx, year: number) {
    const rows = await tx
      .select({ code: ledgerAccounts.code, type: ledgerAccounts.type, net: sql<string>`coalesce(sum(${journalLines.credit} - ${journalLines.debit}), 0)` })
      .from(journalLines)
      .innerJoin(journalEntries, eq(journalEntries.id, journalLines.entryId))
      .innerJoin(ledgerAccounts, eq(ledgerAccounts.id, journalLines.ledgerAccountId))
      .where(sql`${journalEntries.date} between ${`${year}-01-01`} and ${`${year}-12-31`}`)
      .groupBy(ledgerAccounts.code, ledgerAccounts.type);
    const lines = (type: 'income' | 'expense') =>
      rows.filter((r) => r.type === type && r.code !== LEDGER.citExpense).map((r) => ({ code: r.code, amount: type === 'income' ? BigInt(r.net) : -BigInt(r.net) })).sort((a, b) => a.code.localeCompare(b.code));
    const income = lines('income');
    const expenses = lines('expense');
    const sum = (ls: { amount: bigint }[]) => ls.reduce((s, l) => s + l.amount, 0n);
    const paid = await tx.select({ amount: taxReturns.filedAmount }).from(taxReturns).where(and(eq(taxReturns.type, 'cit-prepayment'), eq(taxReturns.status, 'paid'), like(taxReturns.period, `${year}%`)));
    const booked = -BigInt(rows.find((r) => r.code === LEDGER.citExpense)?.net ?? '0');
    return { year, rateBps: CIT_RATE_BPS, income, expenses, booked, ...citProvision(sum(income), sum(expenses), CIT_RATE_BPS, paid.reduce((s, p) => s + (p.amount ?? 0n), 0n)) };
  }

  /** Accounting profit at the company rate. Tax adjustments (non-deductibles, losses) are the accountant's. */
  cit(year: number) {
    return this.tx.withTx((tx) => this.figures(tx, year));
  }

  /** Books (or corrects) the year's charge so 5960 equals the calculation. */
  provide(year: number) {
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`cit:${companyId}:${year}`}, 0))`);
      const f = await this.figures(tx, year);
      const delta = f.charge - f.booked;
      if (delta === 0n) throw new AppError('conflict', 'The books already carry this provision.');
      const today = this.clock.today();
      const size = delta > 0n ? delta : -delta;
      await this.ledger.post(tx, {
        date: today < `${year}-12-31` ? today : `${year}-12-31`,
        memo: `Corporate income tax provision ${year}`,
        source: { type: 'cit-provision', id: sourceUuid(companyId, 'cit', String(year)), ref: `CIT-${year}` },
        lines: [
          { account: delta > 0n ? LEDGER.citExpense : LEDGER.cit, debit: size },
          { account: delta > 0n ? LEDGER.cit : LEDGER.citExpense, credit: size },
        ],
      });
      await this.audit.record({ action: 'post', entity: 'tax-return', entityId: `cit-${year}`, entityRef: `CIT ${year}`, summary: `Booked CIT provision ${f.charge} RWF for ${year}`, module: 'taxes' });
      return this.figures(tx, year);
    });
  }
}
