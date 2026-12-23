/** Contractors, quotes, landlord approval, work orders, preventive schedules and assets (flows 6, 7). */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, lte } from 'drizzle-orm';
import { z } from 'zod';
import { CommsService } from '../../comms/comms.service.js';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/database.module.js';
import { landlords, maintenanceTickets, properties } from '../../database/schema/real-estate.js';
import { rentalRecords as R } from '../../database/schema/rentals.js';
import { TxService } from '../../database/tx.service.js';
import { addMonths } from '../../domain/dates.js';
import { linkParty } from '../../parties/link.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { MaintenanceService } from '../maintenance.service.js';
import * as v from '../views.js';
import { add, find, must, patch, rwf, systemActor, type Rec } from './records.js';
import { day, lines, one, phone, req, str } from './shared.js';
import type { Register } from './types.js';

const ticketOf = async (tx: Tx, key: string) =>
  one(
    await tx.select().from(maintenanceTickets).where(z.uuid().safeParse(key).success ? eq(maintenanceTickets.id, key) : eq(maintenanceTickets.ref, key)),
    'Repair request',
  );

export const workDone = z.object({ notes: req, materials: str.optional(), minutes: z.coerce.number().int().nonnegative().optional(), signedBy: str.optional(), photos: z.array(z.string()).optional(), checklist: lines.optional() });

@Injectable()
export class UpkeepService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly comms: CommsService,
    private readonly maintenance: MaintenanceService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  registers(): Record<string, Register> {
    return {
      contractors: {
        prefix: 'CT',
        status: 'active',
        schema: z.object({ name: req, phone, email: z.email().optional(), trades: req, rate: rwf.optional(), insuranceExpiry: day.optional(), licenceExpiry: day.optional() }),
        create: async ({ tx, body }) => ({
          partyId: await linkParty(tx, this.config.get('PII_KEY', { infer: true }), { name: body.name, phone: body.phone, email: body.email, role: 'contractor' }),
          dueOn: body.insuranceExpiry,
        }),
        actions: {
          rate: { schema: z.object({ stars: z.coerce.number().int().min(1).max(5) }), run: async ({ rec, body }) => ({ data: { ratings: [...((rec.data.ratings as number[]) ?? []), body.stars] } }) },
          suspend: { from: ['active'], to: 'suspended' },
          reinstate: { from: ['suspended'], to: 'active' },
        },
      },
      quotes: {
        prefix: 'QT',
        status: 'requested',
        schema: z.object({ ticketRef: req, contractorId: z.uuid(), amount: rwf.optional(), note: str.optional() }),
        create: async ({ tx, body }) => {
          const ticket = await ticketOf(tx, body.ticketRef);
          const contractor = await must(tx, 'contractors', body.contractorId);
          if (contractor.status !== 'active') throw new AppError('conflict', 'This contractor is suspended.');
          Object.assign(body, { title: ticket.title, contractor: contractor.data.name });
          await this.comms.send('maintenance.update', { partyId: contractor.partyId! }, { ref: ticket.ref, body: `please quote for: ${ticket.title}` });
          return { parentId: ticket.id, propertyId: ticket.propertyId, unitId: ticket.unitId, partyId: contractor.partyId, amount: body.amount ? BigInt(body.amount) : undefined, status: body.amount ? 'submitted' : 'requested' };
        },
        actions: {
          submit: { from: ['requested', 'submitted'], to: 'submitted', schema: z.object({ amount: rwf, note: str.optional() }), run: async ({ body }) => ({ amount: BigInt(body.amount), data: body }) },
          accept: { from: ['submitted'], run: async ({ tx, rec }) => this.accept(tx, rec) },
          reject: { from: ['submitted', 'requested'], to: 'rejected' },
        },
      },
      'work-orders': {
        prefix: 'WO',
        status: 'issued',
        schema: z.never(),
        actions: {
          done: { from: ['issued'], to: 'done', schema: workDone, run: async ({ rec, body }) => this.done(rec, body) },
          'sign-off': { from: ['done'], to: 'signed-off', schema: z.object({ signedBy: req }), run: async ({ body }) => ({ data: { signedBy: body.signedBy } }) },
          bill: {
            from: ['done', 'signed-off'],
            to: 'billed',
            schema: z.object({ cost: rwf, chargeTo: z.enum(['landlord', 'tenant', 'pec']).default('landlord') }),
            run: async ({ tx, user, rec, body }) => {
              const [ticket] = await tx.select().from(maintenanceTickets).where(eq(maintenanceTickets.id, rec.parentId!));
              const approved = BigInt(rec.amount ?? 0n);
              if (BigInt(body.cost) > approved) throw new AppError('conflict', `The bill is above the approved quote of ${approved.toLocaleString('en-US')} RWF.`);
              await this.maintenance.close(user, ticket!.ref, { cost: BigInt(body.cost), chargeTo: body.chargeTo, vendor: rec.data.contractor as string });
              return { data: { billed: body.cost, chargeTo: body.chargeTo } };
            },
          },
        },
      },
      preventive: {
        prefix: 'PM',
        status: 'active',
        schema: z.object({ propertyId: z.uuid(), title: req.min(3), everyMonths: z.coerce.number().int().min(1).max(60), nextDue: day }),
        create: async ({ body }) => ({ propertyId: body.propertyId, dueOn: body.nextDue }),
        actions: { stop: { from: ['active'], to: 'stopped' } },
      },
      assets: {
        prefix: 'AS',
        status: 'in-service',
        schema: z.object({ propertyId: z.uuid(), name: req, serial: str.optional(), warrantyUntil: day.optional(), supplier: str.optional() }),
        create: async ({ body }) => ({ propertyId: body.propertyId, dueOn: body.warrantyUntil }),
        actions: {
          service: { schema: z.object({ note: req, date: day }), run: async ({ rec, body }) => ({ data: { history: [...((rec.data.history as object[]) ?? []), body] } }) },
          retire: { from: ['in-service'], to: 'retired' },
        },
      },
    };
  }

  done(rec: Rec, body: z.output<typeof workDone>) {
    return { at: this.clock.now(), data: { completion: body, ...(body.signedBy && { signedBy: body.signedBy }) } };
  }

  /** Above the landlord's limit the owner decides first. */
  private async accept(tx: Tx, quote: Rec) {
    const owner = one(
      await tx.select({ landlordId: landlords.id, partyId: landlords.partyId, property: properties.name }).from(properties).innerJoin(landlords, eq(landlords.id, properties.landlordId)).where(eq(properties.id, quote.propertyId!)),
      'Property',
    );
    const [agreement] = (await find(tx, 'agreements', eq(R.status, 'signed'))).filter((a) => a.data.landlordId === owner.landlordId);
    const limit = agreement ? BigInt(agreement.data.approvalLimit as string) : v.MAINTENANCE_LIMIT;
    if (quote.amount! > limit) {
      await add(tx, 'approvals', 'LA', { status: 'pending', parentId: quote.id, propertyId: quote.propertyId, partyId: owner.partyId, amount: quote.amount, data: { title: quote.data.title, property: owner.property } });
      if (owner.partyId) await this.comms.send('notice.general', { partyId: owner.partyId }, { title: 'Repair to approve', body: `a repair at ${owner.property} needs your approval in your account.` });
      return { status: 'awaiting-landlord' };
    }
    await this.issue(tx, quote);
    return { status: 'accepted' };
  }

  async issue(tx: Tx, quote: Rec) {
    await add(tx, 'work-orders', 'WO', { status: 'issued', parentId: quote.parentId, propertyId: quote.propertyId, unitId: quote.unitId, partyId: quote.partyId, amount: quote.amount, key: quote.parentId, data: { quoteRef: quote.ref, title: quote.data.title, contractor: quote.data.contractor } });
  }

  /** The landlord's answer, from the account or recorded by staff. */
  async decide(tx: Tx, approval: Rec, approved: boolean, note?: string) {
    const quote = await must(tx, 'quotes', approval.parentId!, true);
    if (approved) await this.issue(tx, quote);
    await patch(tx, quote, { status: approved ? 'accepted' : 'rejected' });
    return { status: approved ? 'approved' : 'rejected', data: { note, decidedOn: this.clock.today() } };
  }

  /** Due schedules become repair requests (and so work items). */
  run() {
    const today = this.clock.today();
    return this.tx.withTx(async (tx) => {
      for (const s of await find(tx, 'preventive', eq(R.status, 'active'), lte(R.dueOn, today))) {
        const user: SessionUser = systemActor();
        await this.maintenance.report(user, { propertyId: s.propertyId!, category: 'other', priority: 'medium', title: s.data.title as string, description: `Preventive schedule ${s.ref}` });
        let next = s.dueOn!;
        while (next <= today) next = addMonths(next, Number(s.data.everyMonths));
        await patch(tx, s, { dueOn: next });
      }
    });
  }
}
