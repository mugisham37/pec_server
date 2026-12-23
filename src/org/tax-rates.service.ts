import { Injectable } from '@nestjs/common';
import { and, desc, eq, lte } from 'drizzle-orm';
import { TxService } from '../database/tx.service.js';
import { taxRateVersions } from '../database/schema/index.js';
import type { TaxRateVersion } from '../domain/payroll.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { TaxRateInput } from './org.schemas.js';

type Row = typeof taxRateVersions.$inferSelect;

const view = (r: Row): TaxRateVersion => ({
  ...(r.rates as Omit<TaxRateVersion, 'id' | 'effectiveFrom' | 'createdAt' | 'createdBy' | 'note'>),
  id: r.id,
  effectiveFrom: r.effectiveFrom,
  note: r.note ?? undefined,
  createdAt: r.createdAt.toISOString(),
  createdBy: r.createdBy ?? undefined,
});

/** Effective-dated rates. A version that has started is never edited: filed months keep their rates. */
@Injectable()
export class TaxRatesService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  /** The version in force for `companyId` on `date` (YYYY-MM-DD). Joins the caller's transaction. */
  at(companyId: string, date: string): Promise<TaxRateVersion> {
    const read = () =>
      this.tx.withTx(async (tx) => {
        const [row] = await tx
          .select()
          .from(taxRateVersions)
          .where(and(eq(taxRateVersions.companyId, companyId), lte(taxRateVersions.effectiveFrom, date)))
          .orderBy(desc(taxRateVersions.effectiveFrom))
          .limit(1);
        if (!row) throw new AppError('conflict', `No tax rates in force on ${date}`);
        return view(row);
      });
    return CompanyContext.get()?.companyId === companyId ? read() : CompanyContext.run({ companyId }, read);
  }

  async list() {
    const rows = await this.tx.withTx((tx) => tx.select().from(taxRateVersions).orderBy(desc(taxRateVersions.effectiveFrom)));
    return rows.map(view);
  }

  add({ effectiveFrom, note, ...rates }: TaxRateInput) {
    if (effectiveFrom <= this.clock.today()) throw new AppError('invalid', 'Pick a start date after today. Past months keep their rates.');
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      // A version already scheduled for the same day is replaced.
      const replaced = await tx.delete(taxRateVersions).where(eq(taxRateVersions.effectiveFrom, effectiveFrom)).returning({ id: taxRateVersions.id });
      const [row] = await tx.insert(taxRateVersions).values({ companyId, effectiveFrom, rates, note, createdBy: userId }).returning();
      await this.audit.record({
        action: 'update',
        module: 'settings.taxes',
        risk: 'high',
        entity: 'tax-rates',
        entityId: row.id,
        entityRef: `Tax rates from ${effectiveFrom}`,
        summary: `${replaced.length ? 'Replaced' : 'Scheduled'} tax rates from ${effectiveFrom}`,
        after: { effectiveFrom, note, ...rates },
      });
      return view(row);
    });
  }

  cancel(id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(taxRateVersions).where(eq(taxRateVersions.id, id)).for('update');
      if (!row) throw new AppError('not-found', 'Rate version not found.');
      if (row.effectiveFrom <= this.clock.today()) throw new AppError('conflict', "Rates already in use can't be removed.");
      await tx.delete(taxRateVersions).where(eq(taxRateVersions.id, id));
      await this.audit.record({
        action: 'delete',
        module: 'settings.taxes',
        risk: 'high',
        entity: 'tax-rates',
        entityId: id,
        entityRef: `Tax rates from ${row.effectiveFrom}`,
        summary: `Cancelled tax rates scheduled from ${row.effectiveFrom}`,
        before: view(row),
      });
    });
  }
}
