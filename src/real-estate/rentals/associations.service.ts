/** Owners' associations (plan §6.1): yearly budgets, monthly contributions per unit, a reserve fund and owners' statements. */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import { CommsService } from '../../comms/comms.service.js';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/database.module.js';
import { units } from '../../database/schema/real-estate.js';
import { TxService } from '../../database/tx.service.js';
import { periodOf } from '../../domain/dates.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import { linkParty } from '../../parties/link.js';
import type { Booking } from '../../payments/purpose.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { DEPT } from '../common.js';
import { poolShare } from './billing.service.js';
import { add, big, find, must, patch, rwf, R, type Rec } from './records.js';
import { day, phone, req, str, unitOf } from './shared.js';
import type { Register } from './types.js';

const total = (rows: Rec[]) => rows.reduce((n, r) => n + (r.amount ?? 0n), 0n);
export const fundBalance = (contributions: { status: string; amount: bigint | null }[], expenses: { amount: bigint | null }[]) =>
  contributions.filter((c) => c.status === 'paid').reduce((n, c) => n + c.amount!, 0n) - expenses.reduce((n, e) => n + e.amount!, 0n);

@Injectable()
export class AssociationsService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly comms: CommsService,
    private readonly ledger: LedgerService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  registers(): Record<string, Register> {
    return {
      associations: {
        prefix: 'OA',
        status: 'active',
        schema: z.object({ propertyId: z.uuid(), name: req }),
        create: async ({ body }) => ({ propertyId: body.propertyId, key: body.propertyId }),
        actions: {
          spend: {
            from: ['active'],
            finance: true,
            schema: z.object({ accountId: z.uuid(), amount: rwf, description: req.min(3), date: day.optional() }),
            // The command holds the association's row lock, so the balance check can't be raced.
            run: async ({ tx, rec, body }) => this.spend(tx, rec, body),
          },
        },
      },
      members: {
        prefix: 'OM',
        status: 'active',
        schema: z.object({ associationId: z.uuid(), unitId: z.uuid(), name: req, phone, email: z.email().optional(), note: str.optional() }),
        create: async ({ tx, body }) => {
          const association = await must(tx, 'associations', body.associationId);
          const { unit, property } = await unitOf(tx, body.unitId);
          if (property.id !== association.propertyId) throw new AppError('invalid', "That unit isn't in this association's property.");
          const partyId = await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: body.name, phone: body.phone, email: body.email, role: 'unit-owner' });
          Object.assign(body, { association: association.data.name, unit: `${property.name} ${unit.label}` });
          return { parentId: association.id, propertyId: property.id, unitId: unit.id, partyId, key: unit.id };
        },
        actions: { remove: { from: ['active'], to: 'former', run: async () => ({ key: null }) } },
      },
      'association-budgets': {
        prefix: 'OB',
        status: 'draft',
        schema: z.object({ associationId: z.uuid(), year: z.coerce.number().int().min(2020).max(2100), amount: rwf, note: str.optional() }),
        create: async ({ tx, body }) => {
          const association = await must(tx, 'associations', body.associationId);
          Object.assign(body, { association: association.data.name });
          return { parentId: association.id, propertyId: association.propertyId, amount: BigInt(body.amount), key: `${association.id}|${body.year}` };
        },
        actions: {
          approve: { from: ['draft'], to: 'approved' },
          bill: { from: ['approved'], run: async ({ tx, rec }) => ({ data: { billed: await this.bill(tx, rec, periodOf(this.clock.today())) } }) },
        },
      },
      contributions: { prefix: 'OC', status: 'due', schema: z.never() },
      'fund-expenses': { prefix: 'OE', status: 'paid', schema: z.never() },
    };
  }

  /** A twelfth of the year, split by floor area. One per unit and month; units without an owner are not billed. */
  private async bill(tx: Tx, budget: Rec, period: string) {
    if (!period.startsWith(String(budget.data.year))) throw new AppError('conflict', `This budget is for ${budget.data.year}.`);
    const all = await tx.select().from(units).where(and(eq(units.propertyId, budget.propertyId!), isNull(units.deletedAt)));
    const size = all.reduce((n, u) => n + u.sizeSqm, 0);
    const members = await find(tx, 'members', eq(R.parentId, budget.parentId!), eq(R.status, 'active'));
    const billed = new Set((await find(tx, 'contributions', eq(R.parentId, budget.parentId!))).map((c) => c.data.key));
    let count = 0;
    for (const m of members) {
      const unit = all.find((u) => u.id === m.unitId);
      const key = `${m.unitId}|${period}`;
      if (!unit || billed.has(key)) continue;
      const amount = poolShare(budget.amount! / 12n, 'size', unit.sizeSqm, size, all.length);
      if (amount <= 0n) continue;
      const row = await add(tx, 'contributions', 'OC', { status: 'due', parentId: budget.parentId, propertyId: budget.propertyId, unitId: m.unitId, partyId: m.partyId, amount, key, dueOn: `${period}-28`, data: { key, period, association: m.data.association, unit: m.data.unit, owner: m.data.name } });
      await this.comms.send('notice.general', { partyId: m.partyId! }, { title: 'Contribution due', body: `${amount.toLocaleString('en-US')} RWF to ${m.data.association} for ${period}. Pay it in your account.` }, { type: 'contribution', id: row.id });
      count++;
    }
    return count;
  }

  private async spend(tx: Tx, association: Rec, body: { accountId: string; amount: string; description: string; date?: string }) {
    const balance = fundBalance(await find(tx, 'contributions', eq(R.parentId, association.id)), await find(tx, 'fund-expenses', eq(R.parentId, association.id)));
    const amount = BigInt(body.amount);
    if (amount <= 0n || amount > balance) throw new AppError('conflict', `The reserve fund holds ${balance.toLocaleString('en-US')} RWF.`);
    const date = body.date ?? this.clock.today();
    const row = await add(tx, 'fund-expenses', 'OE', { status: 'paid', parentId: association.id, propertyId: association.propertyId, amount, dueOn: date, data: { description: body.description, association: association.data.name, date } });
    await this.ledger.moveMoney(tx, { accountId: body.accountId, amount, direction: 'out', ledgerCode: LEDGER.reserveFund, departmentId: DEPT, date, memo: `${association.data.name}: ${body.description}`, source: { type: 'fund-expense', id: row.id, ref: row.ref } });
    return { data: { lastSpent: body.description } };
  }

  /** A contribution paid through a payment intent. */
  async paid(tx: Tx, id: string, booking: Booking, amount: bigint) {
    const rec = await must(tx, 'contributions', id, true);
    if (rec.status !== 'due' || amount !== rec.amount) throw new AppError('conflict', 'This contribution is not waiting for this payment.');
    await this.ledger.moveMoney(tx, { accountId: booking.accountId, amount, direction: 'in', ledgerCode: LEDGER.reserveFund, departmentId: DEPT, partyId: rec.partyId, date: this.clock.today(), memo: `${rec.data.association} ${rec.data.period} ${rec.data.unit}`, source: { type: 'contribution', id: rec.id, ref: rec.ref }, reference: booking.reference, method: booking.method });
    await patch(tx, rec, { status: 'paid', data: { paidOn: this.clock.today() } });
  }

  /** The owner's account. Every row is their own, or an association total (no other owner's data). */
  async account(tx: Tx, partyId: string, section: string): Promise<object[]> {
    const mine = await find(tx, 'contributions', eq(R.partyId, partyId));
    if (section === 'contributions') return mine.map((c) => ({ id: c.id, ref: c.ref, association: c.data.association, unit: c.data.unit, period: c.data.period, amount: c.amount, dueDate: c.dueOn, status: c.status, actions: c.status === 'due' ? ['pay'] : [] }));
    if (section !== 'statements') throw new AppError('not-found', 'Not found.');
    const ids = [...new Set((await find(tx, 'members', eq(R.partyId, partyId))).map((m) => m.parentId!))];
    if (!ids.length) return [];
    const all = await find(tx, 'contributions', inArray(R.parentId, ids));
    const spent = await find(tx, 'fund-expenses', inArray(R.parentId, ids));
    return Promise.all(
      ids.map(async (id) => {
        const a = await must(tx, 'associations', id);
        const of = all.filter((c) => c.parentId === id);
        const out = spent.filter((e) => e.parentId === id);
        const own = mine.filter((c) => c.parentId === id);
        return {
          id,
          association: a.data.name,
          collected: total(of.filter((c) => c.status === 'paid')),
          spent: total(out),
          balance: fundBalance(of, out),
          paid: total(own.filter((c) => c.status === 'paid')),
          due: total(own.filter((c) => c.status === 'due')),
          expenses: out.slice(0, 12).map((e) => `${e.data.date}: ${e.data.description} (${e.amount!.toLocaleString('en-US')} RWF)`).join('\n'),
        };
      }),
    );
  }

  /** Daily: this month's contributions for every approved budget of the year. Safe to repeat. */
  async run() {
    const period = periodOf(this.clock.today());
    await this.tx.withTx(async (tx) => {
      for (const budget of await find(tx, 'association-budgets', eq(R.status, 'approved'))) if (period.startsWith(String(budget.data.year))) await this.bill(tx, budget, period);
    });
  }
}
