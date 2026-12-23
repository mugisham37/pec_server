import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { TxService } from '../database/tx.service.js';
import { numberCounters, numberFormats } from '../database/schema/index.js';
import { DEFAULT_NUMBER_FORMATS, type DocType, type NumberFormat } from '../domain/settings.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import { assertVersion } from './company.service.js';
import type { NumberFormatInput } from './org.schemas.js';

type Counter = { docType: DocType; year: number; last: number };

/**
 * Highest number already issued on the counter this reset rule would use. Switching the rule
 * moves to another counter, so take the highest of both to never repeat a ref.
 */
export function lastUsed(counters: Counter[], docType: DocType, reset: NumberFormat['reset'], year: number): number {
  const mine = counters.filter((c) => c.docType === docType && (reset === 'never' || c.year === 0 || c.year === year));
  return Math.max(0, ...mine.map((c) => c.last));
}

@Injectable()
export class NumberFormatsService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  private year = () => Number(this.clock.today().slice(0, 4));

  private async load(tx: Parameters<Parameters<TxService['withTx']>[0]>[0]) {
    const saved = await tx.select().from(numberFormats);
    const counters = await tx.select({ docType: numberCounters.docType, year: numberCounters.year, last: numberCounters.last }).from(numberCounters).for('update');
    const formats = DEFAULT_NUMBER_FORMATS.map((d) => {
      const row = saved.find((s) => s.docType === d.docType);
      const { prefix, sep, year, pad, reset } = (row ?? d) as NumberFormat;
      return { id: d.docType, docType: d.docType, label: row?.label ?? d.label, prefix, sep, year, pad, reset, version: row?.version ?? 0 };
    });
    return { formats, counters };
  }

  private state = (f: { docType: DocType; reset: NumberFormat['reset'] }, counters: Counter[]) => {
    const last = lastUsed(counters, f.docType, f.reset, this.year());
    return { last, next: last + 1 };
  };

  list() {
    return this.tx.withTx(async (tx) => {
      const { formats, counters } = await this.load(tx);
      return formats.map((f) => ({ ...f, ...this.state(f, counters) }));
    });
  }

  update(docType: DocType, { next, ...input }: NumberFormatInput, ifMatch?: number) {
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const { formats, counters } = await this.load(tx);
      const before = formats.find((f) => f.docType === docType)!;
      assertVersion(before.version, ifMatch);
      // Defaults share "PO" (purchase orders, payouts); keeping your own prefix is always fine.
      const clash = input.prefix !== before.prefix && formats.find((f) => f.docType !== docType && f.prefix === input.prefix);
      if (clash) throw new AppError('invalid', `Prefix already used by ${clash.label}`);
      const state = this.state({ docType, reset: input.reset }, counters);
      // shortcut: the counter only moves forward, so a raised "next" can't be lowered again.
      if (next <= state.last) throw new AppError('invalid', `Already used up to ${state.last}. Next must be ${state.next} or more`);

      const changed = (['prefix', 'sep', 'year', 'pad', 'reset'] as const).filter((k) => before[k] !== input[k]);
      const moved = next !== this.state(before, counters).next;
      if (!changed.length && !moved) return { ...before, ...state };

      const version = before.version + 1;
      await tx
        .insert(numberFormats)
        .values({ ...input, companyId, docType, label: before.label, createdBy: userId, version })
        .onConflictDoUpdate({ target: [numberFormats.companyId, numberFormats.docType], set: { ...input, version, updatedAt: new Date() } });
      await tx
        .insert(numberCounters)
        .values({ companyId, docType, year: input.reset === 'never' ? 0 : this.year(), last: next - 1, createdBy: userId })
        .onConflictDoUpdate({
          target: [numberCounters.companyId, numberCounters.docType, numberCounters.year],
          set: { last: sql`greatest(${numberCounters.last}, ${next - 1})`, updatedAt: new Date() },
        });
      await this.audit.record({
        action: 'update',
        module: 'settings.company',
        risk: 'medium',
        entity: 'number-format',
        entityId: docType,
        entityRef: before.label,
        summary: `Changed ${before.label.toLowerCase()} numbering`,
        diff: {
          ...Object.fromEntries(changed.map((k) => [k, [before[k], input[k]]])),
          ...(moved && { next: [this.state(before, counters).next, next] }),
        },
      });
      return { ...before, ...input, version, last: next - 1, next };
    });
  }
}
