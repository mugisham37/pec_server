/** Service charges, utilities, USD rates, the monthly statement, rent escalation and collections (flows 3, 4, 5). */
import { Injectable } from '@nestjs/common';
import { and, eq, gte, inArray, isNull, lte, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CommsService } from '../../comms/comms.service.js';
import type { Tx } from '../../database/database.module.js';
import { leases, rentInvoices, rentPayments, tenants, units } from '../../database/schema/real-estate.js';
import { rentalRecords as R } from '../../database/schema/rentals.js';
import { TxService } from '../../database/tx.service.js';
import { addDays, addMonths, periodOf } from '../../domain/dates.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { NumberingService } from '../../shared/numbering/numbering.service.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { BookRepository } from '../book.repository.js';
import * as v from '../views.js';
import { add, big, find, must, patch, rwf } from './records.js';
import { day, one, req, str, termsOf, unitOf } from './shared.js';
import { noticeDays, stageFor, STAGES, TenancyService } from './tenancy.service.js';
import type { Register } from './types.js';

/** A pool's month across a property's units, by floor area or equally. Rounded down; vacant units' shares stay with the owner. */
export const poolShare = (monthly: bigint, split: string, size: number, totalSize: number, count: number) =>
  split === 'size' ? (totalSize ? (monthly * BigInt(size)) / BigInt(totalSize) : 0n) : count ? monthly / BigInt(count) : 0n;

export const escalated = (rent: bigint, e: { type: 'percent' | 'step'; value: number }) =>
  e.type === 'step' ? rent + BigInt(Math.round(e.value)) : rent + (rent * BigInt(Math.round(e.value * 100)) + 5000n) / 10_000n;

@Injectable()
export class BillingService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly comms: CommsService,
    private readonly numbering: NumberingService,
    private readonly books: BookRepository,
    private readonly tenancy: TenancyService,
  ) {}

  private activeLeases(tx: Tx, ...where: Parameters<typeof and>) {
    const today = this.clock.today();
    return tx.select({ lease: leases, unit: units }).from(leases).innerJoin(units, eq(units.id, leases.unitId)).where(and(eq(leases.status, 'active'), lte(leases.start, today), gte(leases.end, today), ...where));
  }

  /** One charge per lease, month and kind: a second amount is added to it. */
  private async charge(tx: Tx, leaseId: string, period: string, kind: 'service-charge' | 'utility', amount: bigint, description: string) {
    if (amount <= 0n) return;
    const { companyId } = CompanyContext.require();
    const today = this.clock.today();
    const [existing] = await tx.select().from(rentInvoices).where(and(eq(rentInvoices.leaseId, leaseId), eq(rentInvoices.period, period), eq(rentInvoices.kind, kind))).for('update');
    if (existing) {
      await tx.update(rentInvoices).set({ amount: existing.amount + amount, cancelledAt: null, description: `${existing.description}; ${description}` }).where(eq(rentInvoices.id, existing.id));
      return;
    }
    const ref = await this.numbering.next(tx, companyId, 'rent-invoice');
    await tx.insert(rentInvoices).values({ companyId, leaseId, period, kind, amount, ref, dueDate: addDays(today, 7), description });
  }

  private async pool(tx: Tx, poolId: string, total: bigint, period: string, label: string) {
    const pool = await must(tx, 'charge-pools', poolId);
    const all = await tx.select().from(units).where(and(eq(units.propertyId, pool.propertyId!), isNull(units.deletedAt)));
    const size = all.reduce((n, u) => n + u.sizeSqm, 0);
    let billed = 0n;
    for (const { lease, unit } of await this.activeLeases(tx, inArray(leases.unitId, all.map((u) => u.id)))) {
      const share = poolShare(total, pool.data.split as string, unit.sizeSqm, size, all.length);
      await this.charge(tx, lease.id, period, 'service-charge', share, `${pool.data.name} ${label}`);
      billed += share;
    }
    return billed;
  }

  registers(): Record<string, Register> {
    return {
      'charge-pools': {
        prefix: 'SC',
        status: 'active',
        schema: z.object({ propertyId: z.uuid(), name: req, monthly: rwf, split: z.enum(['size', 'equal']).default('size') }),
        create: async ({ body }) => ({ propertyId: body.propertyId, amount: BigInt(body.monthly) }),
        actions: {
          stop: { from: ['active'], to: 'stopped' },
          bill: { from: ['active'], run: async ({ tx, rec }) => this.billPool(tx, rec.id, periodOf(this.clock.today())) },
          'true-up': {
            schema: z.object({ year: z.coerce.number().int().min(2020).max(2100), actual: rwf }),
            run: async ({ tx, rec, body }) => {
              const runs = (await find(tx, 'bill-runs', eq(R.parentId, rec.id))).filter((r) => String(r.data.period).startsWith(String(body.year)));
              const budget = big(rec.data.monthly) * BigInt(runs.length);
              const difference = BigInt(body.actual) - budget;
              await add(tx, 'bill-runs', 'BR', { status: 'done', parentId: rec.id, key: `${rec.id}|true-up-${body.year}`, data: { period: `true-up-${body.year}` } });
              // shortcut: only a shortfall is billed; a surplus is recorded for a credit on the next budget.
              const billed = difference > 0n ? await this.pool(tx, rec.id, difference, periodOf(this.clock.today()), `true-up ${body.year}`) : 0n;
              return { data: { trueUp: { year: body.year, budget: String(budget), actual: body.actual, difference: String(difference), billed: String(billed) } } };
            },
          },
        },
      },
      meters: {
        prefix: 'MT',
        status: 'active',
        schema: z.object({ unitId: z.uuid(), type: z.enum(['electricity', 'water']), number: req, rate: z.coerce.number().int().positive(), initial: z.coerce.number().nonnegative().default(0) }),
        create: async ({ tx, body }) => ({ unitId: body.unitId, propertyId: (await unitOf(tx, body.unitId)).property.id, key: `${body.type}|${body.number}` }),
        actions: { retire: { from: ['active'], to: 'retired', run: async () => ({ key: null }) } },
      },
      readings: {
        prefix: 'RD',
        status: 'recorded',
        schema: z.object({ meterId: z.uuid(), value: z.coerce.number().nonnegative(), date: day.optional() }),
        create: async ({ tx, body }) => this.reading(tx, body),
      },
      tokens: {
        prefix: 'TK',
        status: 'logged',
        schema: z.object({ meterId: z.uuid(), token: req, amount: rwf }),
        create: async ({ tx, body }) => {
          const meter = await must(tx, 'meters', body.meterId);
          return { parentId: meter.id, unitId: meter.unitId, propertyId: meter.propertyId, amount: BigInt(body.amount) };
        },
      },
      'fx-rates': {
        prefix: 'FX',
        status: 'set',
        schema: z.object({ date: day, rate: z.coerce.number().positive().max(100_000), source: str.optional() }),
        create: async ({ body }) => ({ dueOn: body.date, key: body.date }),
      },
      'bill-runs': { prefix: 'BR', status: 'done', schema: z.never() },
    };
  }

  private async reading(tx: Tx, body: { meterId: string; value: number; date?: string; [k: string]: unknown }) {
    const meter = await must(tx, 'meters', body.meterId, true);
    const date = body.date ?? this.clock.today();
    const [last] = await find(tx, 'readings', eq(R.parentId, meter.id));
    const previous = Number(last?.data.value ?? meter.data.initial ?? 0);
    if (body.value < previous) throw new AppError('invalid', `The reading can't be below the last one (${previous}).`);
    const used = body.value - previous;
    const amount = BigInt(Math.round(used * Number(meter.data.rate)));
    const [running] = await this.activeLeases(tx, eq(leases.unitId, meter.unitId!));
    if (running) await this.charge(tx, running.lease.id, periodOf(date), 'utility', amount, `${meter.data.type} ${used} units`);
    Object.assign(body, { date, previous, used });
    return { parentId: meter.id, unitId: meter.unitId, propertyId: meter.propertyId, leaseId: running?.lease.id, amount, dueOn: date, key: `${meter.id}|${date}` };
  }

  private async billPool(tx: Tx, poolId: string, period: string) {
    const [done] = await find(tx, 'bill-runs', eq(R.key, `${poolId}|${period}`));
    if (done) throw new AppError('conflict', `${period} is already billed.`);
    const pool = await must(tx, 'charge-pools', poolId);
    const billed = await this.pool(tx, poolId, big(pool.data.monthly), period, period);
    await add(tx, 'bill-runs', 'BR', { status: 'done', parentId: poolId, key: `${poolId}|${period}`, amount: billed, data: { period } });
    return { data: { lastBilled: period } };
  }

  /** One statement of everything open on a lease, grouped by kind. */
  statement(leaseId: string) {
    return this.tx.withTx(async (tx) => {
      const book = await this.books.load(tx, { leaseIds: [leaseId] });
      const items = v.leaseOpenItems(book, leaseId, this.clock.today());
      const totals: Record<string, bigint> = {};
      for (const i of items) totals[i.kind] = (totals[i.kind] ?? 0n) + i.balance;
      return { leaseId, items, totals, total: v.sumOf(items, (i) => i.balance) };
    });
  }

  /* ── jobs ──────────────────────────────────────────────── */

  /** Monthly: service charges, USD re-rating and one combined statement per tenant. Safe to run daily. */
  async monthly() {
    const period = periodOf(this.clock.today());
    await this.tx.withTx(async (tx) => {
      for (const pool of await find(tx, 'charge-pools', eq(R.status, 'active'))) {
        const [done] = await find(tx, 'bill-runs', eq(R.key, `${pool.id}|${period}`));
        if (!done) await this.billPool(tx, pool.id, period);
      }
      await this.rerate(tx, period);
      for (const { lease } of await this.activeLeases(tx)) {
        const [sent] = await find(tx, 'statements', eq(R.key, `${lease.id}|${period}`));
        if (sent) continue;
        const { total } = await this.statement(lease.id);
        if (!total) continue;
        const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, lease.tenantId));
        await add(tx, 'statements', 'ST', { status: 'sent', leaseId: lease.id, partyId: tenant?.partyId, key: `${lease.id}|${period}`, amount: total, data: { period } });
        if (tenant?.partyId) await this.comms.send('statement.ready', { partyId: tenant.partyId }, { name: tenant.name, period }, { type: 'lease', id: lease.id });
      }
    });
  }

  /** USD leases: this month's untouched rent charge is priced at the latest rate, which stays on the invoice. */
  async rerate(tx: Tx, period: string) {
    const [fx] = (await find(tx, 'fx-rates')).sort((a, b) => b.dueOn!.localeCompare(a.dueOn!));
    if (!fx) return;
    for (const { lease } of await this.activeLeases(tx)) {
      const { currency, rentForeign } = termsOf(lease);
      if (currency !== 'USD' || !rentForeign) continue;
      const rate = Number(fx.data.rate);
      await tx
        .update(rentInvoices)
        .set({ amount: BigInt(Math.round(rentForeign * rate)), fx: { currency, foreign: rentForeign, rate, on: fx.dueOn } })
        .where(and(eq(rentInvoices.leaseId, lease.id), eq(rentInvoices.period, period), eq(rentInvoices.kind, 'rent'), isNull(rentInvoices.fx), isNull(rentInvoices.cancelledAt), sql`not exists (select 1 from real_estate.rent_payments p where p.rent_invoice_id = ${rentInvoices.id} and p.reversed_at is null)`));
    }
  }

  /** Notice goes out ahead of the anniversary; the new rent applies on it. */
  async escalations() {
    const today = this.clock.today();
    await this.tx.withTx(async (tx) => {
      for (const { lease } of await this.activeLeases(tx)) {
        const terms = termsOf(lease);
        const e = terms.escalation;
        if (!e) continue;
        const years = Array.from({ length: 30 }, (_, i) => addMonths(lease.start, 12 * (i + 1)));
        const next = years.find((a) => a > (terms.escalatedOn ?? lease.start));
        if (!next || next > lease.end) continue;
        const rent = escalated(lease.rent, e);
        const [notice] = await find(tx, 'notices', eq(R.key, `${lease.id}|${next}`));
        if (!notice && today >= addDays(next, -Math.max(e.noticeDays, noticeDays('rent-change')))) {
          const [tenant] = await tx.select().from(tenants).where(eq(tenants.id, lease.tenantId));
          const row = await add(tx, 'notices', 'NT', { status: 'sent', leaseId: lease.id, unitId: lease.unitId, partyId: tenant?.partyId, dueOn: next, at: this.clock.now(), key: `${lease.id}|${next}`, data: { type: 'rent-change', body: `Your rent becomes ${rent.toLocaleString('en-US')} RWF per month.` } });
          if (tenant?.partyId) await this.comms.send('notice.rent-change', { partyId: tenant.partyId }, { name: tenant.name, body: `your rent becomes ${rent.toLocaleString('en-US')} RWF from ${next}.` }, { type: 'notice', id: row.id });
        }
        if (today < next) continue;
        await tx.update(leases).set({ rent, terms: { ...(lease.terms as object), escalatedOn: next }, version: lease.version + 1 }).where(eq(leases.id, lease.id));
        await tx
          .update(rentInvoices)
          .set({ amount: sql`${rentInvoices.amount} + ${rent - lease.rent}` })
          .where(and(eq(rentInvoices.leaseId, lease.id), eq(rentInvoices.kind, 'rent'), isNull(rentInvoices.cancelledAt), gte(rentInvoices.dueDate, next), sql`not exists (select 1 from real_estate.rent_payments p where p.rent_invoice_id = ${rentInvoices.id} and p.reversed_at is null)`));
      }
    });
  }

  /** Cases open and move on by days late; a payment plan pauses them; paying closes them. */
  async collections() {
    const today = this.clock.today();
    await this.tx.withTx(async (tx) => {
      const late = await tx
        .selectDistinct({ id: rentInvoices.leaseId })
        .from(rentInvoices)
        .where(and(isNull(rentInvoices.cancelledAt), sql`${rentInvoices.dueDate} < ${today}::date and ${rentInvoices.amount} > coalesce((select sum(${rentPayments.amount}) from ${rentPayments} where ${rentPayments.rentInvoiceId} = ${rentInvoices.id} and ${rentPayments.reversedAt} is null), 0)`));
      const overdue = new Set(late.map((l) => l.id));
      for (const c of await find(tx, 'collections', inArray(R.status, STAGES.map((s) => s[0])))) {
        if (!overdue.has(c.leaseId!)) await patch(tx, c, { status: 'closed', key: null });
      }
      for (const leaseId of overdue) {
        const [plan] = await find(tx, 'payment-plans', eq(R.leaseId, leaseId), eq(R.status, 'active'));
        if (plan) {
          const book = await this.books.load(tx, { leaseIds: [leaseId] });
          const paidSince = v.sumOf(book.payments.filter((p) => p.paidAt >= plan.createdAt), (p) => p.amount);
          const dueByNow = v.sumOf((plan.data.schedule as { dueOn: string; amount: string }[]).filter((s) => s.dueOn < today), (s) => BigInt(s.amount));
          if (paidSince >= dueByNow) continue;
          await patch(tx, plan, { status: 'broken' });
        }
        const book = await this.books.load(tx, { leaseIds: [leaseId] });
        const stage = stageFor(v.leaseArrears(book, leaseId, today).daysLate);
        if (!stage) continue;
        let [current] = await find(tx, 'collections', eq(R.key, leaseId));
        if (!current) {
          const l = one(await tx.select({ unitId: leases.unitId, partyId: tenants.partyId }).from(leases).innerJoin(tenants, eq(tenants.id, leases.tenantId)).where(eq(leases.id, leaseId)), 'Lease');
          current = await add(tx, 'collections', 'COL', { status: 'open', leaseId, unitId: l.unitId, partyId: l.partyId, key: leaseId });
        }
        const rank = (s: string) => STAGES.findIndex((x) => x[0] === s);
        if (rank(stage) > rank(current.status)) await patch(tx, current, await this.tenancy.letter(tx, current, stage));
      }
    });
  }
}
