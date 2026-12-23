import { Injectable } from '@nestjs/common';
import { and, eq, sql } from 'drizzle-orm';
import type { Tx } from '../../database/database.module.js';
import { numberCounters, numberFormats } from '../../database/schema/index.js';
import { DEFAULT_NUMBER_FORMATS, formatDocNumber, type DocType, type NumberFormat } from '../../domain/settings.js';
import { Clock } from '../clock.js';

@Injectable()
export class NumberingService {
  constructor(private readonly clock: Clock) {}

  /** Next ref, e.g. REQ-2026-0066. Gap-free: the counter row stays locked until `tx` ends. */
  async next(tx: Tx, companyId: string, kind: DocType): Promise<string> {
    const [saved] = await tx
      .select()
      .from(numberFormats)
      .where(and(eq(numberFormats.companyId, companyId), eq(numberFormats.docType, kind)));
    const rule = (saved ?? DEFAULT_NUMBER_FORMATS.find((f) => f.docType === kind)!) as NumberFormat;
    const today = this.clock.today();
    const year = rule.reset === 'never' ? 0 : Number(today.slice(0, 4));
    // Upsert = "UPDATE ... RETURNING" that also creates the year's first counter without a race.
    const [counter] = await tx
      .insert(numberCounters)
      .values({ companyId, docType: kind, year, last: 1 })
      .onConflictDoUpdate({
        target: [numberCounters.companyId, numberCounters.docType, numberCounters.year],
        set: { last: sql`${numberCounters.last} + 1`, updatedAt: new Date() },
      })
      .returning({ last: numberCounters.last });
    return formatDocNumber(rule, today, counter.last);
  }
}
