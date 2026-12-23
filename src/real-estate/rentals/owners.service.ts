/** Landlord agreements, approvals, expenses on their behalf, tax summary, property compliance, sales and developments (flows 11-13). */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/database.module.js';
import { landlords, properties } from '../../database/schema/real-estate.js';
import { TxService } from '../../database/tx.service.js';
import { addDays, addMonths } from '../../domain/dates.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import { linkParty } from '../../parties/link.js';
import { PaymentsService } from '../../payments/payments.service.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { rows } from '../queries.js';
import { DEPT, payAccount } from '../common.js';
import { DealsService } from '../deals.service.js';
import * as v from '../views.js';
import { add, big, find, must, patch, rwf, systemActor, type Rec, R } from './records.js';
import { day, lines, one, phone, req, str } from './shared.js';
import type { Register } from './types.js';
import { UpkeepService } from './upkeep.service.js';

/** Rwanda rental income tax estimate: half of gross is taxable; 0% to 180,000, 20% to 1,000,000, 30% above (per year). */
export function rentalTax(gross: bigint) {
  const base = gross / 2n;
  const band = (from: bigint, to: bigint) => (base > from ? (base < to ? base : to) - from : 0n);
  return (band(180_000n, 1_000_000n) * 20n + band(1_000_000n, base > 1_000_000n ? base : 1_000_000n) * 30n) / 100n;
}

const pay = { method: z.enum(['bank', 'cash', 'momo']).default('bank'), accountId: z.uuid().optional() };

@Injectable()
export class OwnersService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly ledger: LedgerService,
    private readonly payments: PaymentsService,
    private readonly deals: DealsService,
    private readonly upkeep: UpkeepService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }

  registers(): Record<string, Register> {
    return {
      agreements: {
        prefix: 'MA',
        status: 'draft',
        schema: z.object({ landlordId: z.uuid(), feePct: z.coerce.number().min(0).max(30), services: str.optional(), approvalLimit: rwf, start: day, end: day }),
        create: async ({ tx, body }) => {
          const owner = one(await tx.select().from(landlords).where(eq(landlords.id, body.landlordId)), 'Landlord');
          body.landlord = owner.name;
          return { partyId: owner.partyId, dueOn: body.end };
        },
        actions: {
          sign: {
            from: ['draft'],
            to: 'signed',
            schema: z.object({ signedBy: req }),
            run: async ({ tx, rec, body }) => {
              await tx.update(landlords).set({ commissionBps: Math.round(Number(rec.data.feePct) * 100) }).where(eq(landlords.id, rec.data.landlordId as string));
              return { data: { signedBy: body.signedBy, signedOn: this.clock.today() } };
            },
          },
          end: { from: ['signed'], to: 'ended' },
        },
      },
      approvals: {
        prefix: 'LA',
        status: 'pending',
        schema: z.never(),
        actions: {
          approve: { from: ['pending'], schema: z.object({ note: str.optional() }), run: async ({ tx, rec, body }) => this.upkeep.decide(tx, rec, true, body.note) },
          reject: { from: ['pending'], schema: z.object({ reason: req }), run: async ({ tx, rec, body }) => this.upkeep.decide(tx, rec, false, body.reason) },
        },
      },
      expenses: {
        prefix: 'EX',
        status: 'paid',
        schema: z.object({ propertyId: z.uuid(), description: req, amount: rwf, date: day.optional(), ...pay }),
        create: async ({ tx, body }) => {
          const amount = BigInt(body.amount);
          const date = body.date ?? this.clock.today();
          const property = one(await tx.select().from(properties).where(eq(properties.id, body.propertyId)), 'Property');
          // Paid on the landlord's behalf; the monthly statement takes it off the payout.
          await this.ledger.moveMoney(tx, { accountId: await payAccount(tx, body.method, body.accountId), amount, direction: 'out', ledgerCode: LEDGER.payouts, departmentId: DEPT, date, memo: `${body.description} – ${property.name}`, source: { type: 'landlord-expense', id: property.id }, method: body.method });
          body.date = date;
          return { propertyId: property.id, amount, dueOn: date };
        },
      },
      compliance: {
        prefix: 'PC',
        status: 'open',
        schema: z.object({ propertyId: z.uuid(), type: z.enum(['title', 'permit', 'insurance', 'claim', 'valuation', 'property-tax']), number: str.optional(), district: str.optional(), dueOn: day.optional(), amount: rwf.optional(), note: str.optional() }),
        create: async ({ body }) => ({ propertyId: body.propertyId, dueOn: body.dueOn, amount: body.amount ? BigInt(body.amount) : undefined }),
        actions: { done: { from: ['open'], to: 'done' }, reopen: { from: ['done'], to: 'open' } },
      },
      offers: {
        prefix: 'OF',
        status: 'made',
        schema: z.object({ dealRef: req, buyerName: req, phone, amount: rwf }),
        create: async ({ tx, user, body }) => {
          const partyId = await linkParty(tx, this.key, { name: body.buyerName, phone: body.phone, role: 'buyer' });
          await this.deals.moveStage(user, body.dealRef, { stage: 'offer', buyer: body.buyerName, offerAmount: BigInt(body.amount), offerExpires: addDays(this.clock.today(), 14) });
          return { partyId, amount: BigInt(body.amount), key: null };
        },
        actions: {
          accept: {
            from: ['made'],
            to: 'accepted',
            schema: z.object({ agreementDocument: req }),
            run: async ({ tx, user, rec, body }) => {
              await this.deals.moveStage(user, rec.data.dealRef as string, { stage: 'under-contract', agreedPrice: rec.amount!, agreementDocument: body.agreementDocument });
              for (const item of ['title-search', 'mortgage', 'notary', 'land-transfer']) {
                await add(tx, 'checklist', 'DD', { status: 'open', parentId: rec.id, data: { dealRef: rec.data.dealRef, item } });
              }
            },
          },
          reject: { from: ['made'], to: 'rejected' },
        },
      },
      checklist: {
        prefix: 'DD',
        status: 'open',
        schema: z.object({ dealRef: req, item: req }),
        actions: { done: { from: ['open'], to: 'done', schema: z.object({ note: str.optional() }), run: async ({ body }) => ({ data: { note: body.note } }) } },
      },
      'co-agents': {
        prefix: 'CA',
        status: 'agreed',
        schema: z.object({ dealRef: req, name: req, sharePct: z.coerce.number().min(1).max(90) }),
        create: async ({ tx, body }) => {
          const taken = (await find(tx, 'co-agents', sql`${R.data}->>'dealRef' = ${body.dealRef}`)).reduce((n, c) => n + Number(c.data.sharePct), 0);
          if (taken + body.sharePct > 90) throw new AppError('conflict', `Only ${90 - taken}% of this commission is left to share.`);
        },
      },
      instalments: {
        prefix: 'PI',
        status: 'due',
        schema: z.object({ dealRef: req.optional(), reservationId: z.uuid().optional(), partyId: z.uuid().optional(), amount: rwf, dueOn: day }),
        create: async ({ tx, body }) => {
          const reservation = body.reservationId ? await must(tx, 'reservations', body.reservationId) : undefined;
          if (!reservation && !body.dealRef) throw new AppError('invalid', 'Pick a sale or a reservation.');
          return { parentId: reservation?.id, partyId: reservation?.partyId ?? body.partyId, amount: BigInt(body.amount), dueOn: body.dueOn };
        },
        actions: {
          pay: { from: ['due'], schema: z.object(pay), run: async ({ user, rec, body }) => void (await this.payments.recordManual(user, { purpose: 'deposit', subject: { type: 'instalment', id: rec.id }, channel: body.method, accountId: body.accountId } as unknown as Parameters<PaymentsService['recordManual']>[1])) },
        },
      },
      projects: {
        prefix: 'PR',
        status: 'selling',
        schema: z.object({ name: req, district: req, description: str.optional(), blocks: lines.optional() }),
        actions: { complete: { from: ['selling'], to: 'completed' } },
      },
      'project-units': {
        prefix: 'PU',
        status: 'available',
        schema: z.object({ projectId: z.uuid(), label: req, price: rwf, block: str.optional() }),
        create: async ({ tx, body }) => {
          await must(tx, 'projects', body.projectId);
          return { parentId: body.projectId, amount: BigInt(body.price), key: `${body.projectId}|${body.label}` };
        },
      },
      reservations: {
        prefix: 'RS',
        status: 'reserved',
        schema: z.object({ projectUnitId: z.uuid(), name: req, phone, deposit: rwf, instalments: z.coerce.number().int().min(1).max(60) }),
        create: async ({ tx, body }) => {
          const unit = await must(tx, 'project-units', body.projectUnitId, true);
          if (unit.status !== 'available') throw new AppError('conflict', 'This unit is already taken.');
          await patch(tx, unit, { status: 'reserved' });
          const partyId = await linkParty(tx, this.key, { name: body.name, phone: body.phone, role: 'buyer' });
          return { parentId: unit.id, partyId, amount: unit.amount };
        },
        actions: {
          handover: {
            from: ['reserved'],
            to: 'handed-over',
            run: async ({ tx, rec }) => {
              if ((await find(tx, 'instalments', eq(R.parentId, rec.id), eq(R.status, 'due'))).length) throw new AppError('conflict', 'Instalments are still due.');
              await patch(tx, await must(tx, 'project-units', rec.parentId!), { status: 'handed-over' });
            },
          },
        },
      },
    };
  }

  /** Reservation deposit plus equal monthly instalments for the rest. */
  async afterCreate(tx: Tx, kind: string, rec: Rec) {
    // A co-agent added after completion is posted at once.
    if (kind === 'co-agents') return this.deals.splitCommission(tx, rec.data.dealRef as string);
    if (kind !== 'reservations') return;
    const deposit = big(rec.data.deposit);
    const n = BigInt(rec.data.instalments as number);
    const rest = rec.amount! - deposit;
    const parts = [deposit, ...Array.from({ length: Number(n) }, (_, i) => rest / n + (i === 0 ? rest % n : 0n))];
    for (const [i, amount] of parts.entries()) {
      if (amount > 0n) await add(tx, 'instalments', 'PI', { status: 'due', parentId: rec.id, partyId: rec.partyId, amount, dueOn: addMonths(this.clock.today(), i), data: { reservationRef: rec.ref, label: i ? `Instalment ${i}` : 'Reservation deposit' } });
    }
  }

  /** Buyer money received for an instalment. */
  async instalmentPaid(tx: Tx, id: string, booking: { accountId: string; method: string; reference: string }, amount: bigint) {
    const rec = await must(tx, 'instalments', id, true);
    if (rec.status !== 'due') throw new AppError('conflict', 'This instalment is already paid.');
    if (rec.data.dealRef) {
      await this.deals.buyerPayment(systemActor(), rec.data.dealRef as string, { amount, method: booking.method as 'bank', accountId: booking.accountId, reference: booking.reference });
    } else {
      await this.ledger.moveMoney(tx, { accountId: booking.accountId, amount, direction: 'in', ledgerCode: LEDGER.buyerFunds, departmentId: DEPT, date: this.clock.today(), memo: `Off-plan ${rec.ref}`, source: { type: 'instalment', id: rec.id, ref: rec.ref }, reference: booking.reference, method: booking.method as 'bank' });
    }
    await patch(tx, rec, { status: 'paid', at: this.clock.now() });
  }

  /** Gross rent, PEC's fee and expenses per landlord for one year, with the tax estimate. */
  taxSummary(landlordId: string, year: number) {
    return this.tx.withTx(async (tx) => {
      const owner = one(await tx.select().from(landlords).where(eq(landlords.id, landlordId)), 'Landlord');
      const [row] = await rows<{ income: string }>(
        tx,
        sql`select coalesce(sum(p.amount), 0) as income from real_estate.rent_payments p
          join real_estate.rent_invoices i on i.id = p.rent_invoice_id join real_estate.leases l on l.id = p.lease_id
          join real_estate.units u on u.id = l.unit_id join real_estate.properties pr on pr.id = u.property_id
          where pr.landlord_id = ${landlordId} and p.reversed_at is null and i.kind not in ('deposit', 'service-charge', 'utility')
            and extract(year from p.paid_at at time zone 'Africa/Kigali') = ${year}`,
      );
      const mine = await tx.select({ id: properties.id }).from(properties).where(eq(properties.landlordId, landlordId));
      const spent = mine.length ? await find(tx, 'expenses', inArray(R.propertyId, mine.map((p) => p.id)), sql`extract(year from ${R.dueOn}) = ${year}`) : [];
      const income = BigInt(row!.income);
      return { landlordId, landlord: owner.name, year, income, fees: v.commissionOn(income, owner.commissionBps), expenses: v.sumOf(spent, (e) => e.amount!), withholding: rentalTax(income) };
    });
  }
}
