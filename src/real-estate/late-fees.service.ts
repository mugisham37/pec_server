/**
 * Job hook for A12: `CompanyContext.run({ companyId }, () => lateFees.run())` once a day.
 * One late fee per lease and period (unique index), so running it again changes nothing.
 */
import { Injectable } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { TxService } from '../database/tx.service.js';
import { rentInvoices } from '../database/schema/real-estate.js';
import { LATE_FEE_GRACE_DAYS, LATE_FEE_RATE } from '../domain/rules.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { Clock } from '../shared/clock.js';
import { NumberingService } from '../shared/numbering/numbering.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { BookRepository, type Book } from './book.repository.js';
import { rows } from './queries.js';
import * as v from './views.js';

export function dueLateFees(book: Book, asOf: string) {
  return book.invoices.flatMap((inv) => {
    if (inv.kind !== 'rent' || book.invoices.some((i) => i.kind === 'late-fee' && i.leaseId === inv.leaseId && i.period === inv.period)) return [];
    const rule = book.leases.find((l) => l.id === inv.leaseId)?.lateFee ?? { bps: LATE_FEE_RATE * 10_000, afterDays: LATE_FEE_GRACE_DAYS };
    const { outstanding, daysLate } = v.invoiceBalance(book, inv, asOf);
    const amount = daysLate > rule.afterDays ? v.commissionOn(outstanding, rule.bps) : 0n;
    return amount > 0n ? [{ leaseId: inv.leaseId, period: inv.period, amount }] : [];
  });
}

@Injectable()
export class LateFeesService {
  constructor(
    private readonly tx: TxService,
    private readonly books: BookRepository,
    private readonly clock: Clock,
    private readonly numbering: NumberingService,
    private readonly audit: AuditService,
  ) {}

  run() {
    return this.tx.withTx(async (tx) => {
      const { companyId } = CompanyContext.require();
      const today = this.clock.today();
      const candidates = await rows<{ lease_id: string }>(
        tx,
        sql`select distinct i.lease_id from real_estate.rent_invoices i
          where i.kind = 'rent' and i.cancelled_at is null and i.due_date < ${today}::date
            and i.amount > coalesce((select sum(p.amount) from real_estate.rent_payments p where p.rent_invoice_id = i.id and p.reversed_at is null), 0)
            and not exists (select 1 from real_estate.rent_invoices f where f.lease_id = i.lease_id and f.period = i.period and f.kind = 'late-fee' and f.cancelled_at is null)`,
      );
      const book = await this.books.load(tx, { leaseIds: candidates.map((c) => c.lease_id) });
      const due = dueLateFees(book, today);
      for (const fee of due) {
        const ref = await this.numbering.next(tx, companyId, 'rent-invoice');
        const [row] = await tx.insert(rentInvoices).values({ ...fee, companyId, ref, dueDate: today, kind: 'late-fee' }).onConflictDoNothing().returning({ id: rentInvoices.id });
        if (row) await this.audit.record({ action: 'create', entity: 'lease', entityId: fee.leaseId, summary: `Late fee ${ref} of ${fee.amount.toLocaleString('en-US')} RWF for ${fee.period}` });
      }
      return { charged: due.length };
    });
  }
}
