/** The account side for tenants, landlords and contractors. Every read starts from the signed-in party. */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { AccountSummaryRegistry, type UrgentItem } from '../../account/summary.js';
import { and, desc, eq, inArray, isNull } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { landlords, leases, maintenanceTickets, properties, rentInvoices, rentPayments, tenants, units } from '../../database/schema/real-estate.js';
import { documents } from '../../database/schema/records.js';
import { signatures } from '../../database/schema/templates.js';
import { TxService } from '../../database/tx.service.js';
import { addDays, addMonths, periodOf } from '../../domain/dates.js';
import { AccountContext, partyScope } from '../../parties/account/account.context.js';
import { PaymentsService } from '../../payments/payments.service.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { StorageService } from '../../shared/storage/storage.service.js';
import { SignaturesService } from '../../templates/signatures.service.js';
import { BookRepository } from '../book.repository.js';
import { MaintenanceService } from '../maintenance.service.js';
import * as v from '../views.js';
import { add, find, must, patch, rwf, systemActor, R } from './records.js';
import { day, one, req, str } from './shared.js';
import { OwnersService } from './owners.service.js';
import { TenancyService } from './tenancy.service.js';
import { UpkeepService, workDone } from './upkeep.service.js';

const bodies = {
  pay: z.object({ method: z.enum(['momo', 'airtel', 'card']), phone: str.optional() }),
  plan: z.object({ instalments: z.coerce.number().int().min(2).max(24), reason: str.optional() }),
  sign: z.object({ name: req }),
  renew: z.object({ note: str.optional() }),
  request: z.object({ title: req.min(3).max(120), description: str.optional(), priority: z.enum(['low', 'normal', 'urgent']).default('normal'), photo: z.string().max(200).optional() }),
  note: z.object({ note: str.optional(), reason: str.optional() }),
  moveOut: z.object({ moveOutDate: day, reason: req }),
  date: z.object({ date: day }),
  quote: z.object({ amount: rwf, leadDays: z.coerce.number().int().optional(), note: str.optional() }),
};

@Injectable()
export class PortalService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly books: BookRepository,
    private readonly payments: PaymentsService,
    private readonly signaturesService: SignaturesService,
    private readonly storage: StorageService,
    private readonly maintenance: MaintenanceService,
    private readonly tenancy: TenancyService,
    private readonly upkeep: UpkeepService,
    private readonly owners: OwnersService,
    private readonly summaries: AccountSummaryRegistry,
  ) {}

  onModuleInit() {
    this.summaries.register({ key: 'real-estate', urgent: (partyId) => this.urgent(partyId) });
  }

  /** The tenant, landlord and contractor cards on the account home: nothing for people with none of those roles. */
  private urgent(partyId: string): Promise<UrgentItem[]> {
    const today = this.clock.today();
    const rwfText = (n: bigint) => `${n.toLocaleString('en-US')} RWF`;
    return this.tx.withTx(async (tx) => {
      const items: UrgentItem[] = [];
      const own = await tx.select({ id: leases.id }).from(leases).innerJoin(tenants, eq(tenants.id, leases.tenantId)).where(eq(tenants.partyId, partyId));
      if (own.length) {
        const book = await this.books.load(tx, { leaseIds: own.map((o) => o.id) });
        const open = own.flatMap((o) => v.leaseOpenItems(book, o.id, today));
        const total = v.sumOf(open, (i) => i.balance);
        const late = v.sumOf(open.filter((i) => i.dueDate < today), (i) => i.balance);
        if (late > 0n) items.push({ title: 'Your rent is overdue', detail: rwfText(late), href: '/account/tenant/rent', priority: 0 });
        else if (total > 0n) items.push({ title: 'Your rent is due', detail: `${rwfText(total)} by ${open[0]!.dueDate}`, href: '/account/tenant/rent', priority: open[0]!.dueDate <= addDays(today, 3) ? 0 : 2 });
      }
      const approvals = await find(tx, 'approvals', eq(R.partyId, partyId), eq(R.status, 'pending')).limit(3);
      for (const a of approvals) items.push({ title: `Approve a repair at ${a.data.property}`, detail: `${a.data.title} · ${rwfText(a.amount!)}`, href: '/account/landlord/approvals', priority: 1 });
      const jobs = await find(tx, 'work-orders', eq(R.partyId, partyId), eq(R.status, 'issued')).limit(3);
      for (const j of jobs) items.push({ title: `Job to do: ${j.data.title}`, href: '/account/contractor/work-orders', priority: 1 });
      const quotes = await find(tx, 'quotes', eq(R.partyId, partyId), eq(R.status, 'requested')).limit(3);
      for (const q of quotes) items.push({ title: `Quote wanted: ${q.data.title}`, href: '/account/contractor/quote-requests', priority: 1 });
      return items;
    });
  }

  private parse<S extends z.ZodType>(schema: S, body: unknown): z.output<S> {
    const r = schema.safeParse(body ?? {});
    if (!r.success) throw new AppError('invalid', r.error.issues.map((i) => `${i.path.join('.')}: ${i.message}`).join('; '));
    return r.data;
  }

  private mine(tx: Tx) {
    return tx
      .select({ lease: leases, unit: units, property: properties, tenant: tenants })
      .from(leases)
      .innerJoin(tenants, eq(tenants.id, leases.tenantId))
      .innerJoin(units, eq(units.id, leases.unitId))
      .innerJoin(properties, eq(properties.id, units.propertyId))
      .where(partyScope(tenants.partyId))
      .orderBy(desc(leases.start));
  }

  private async book(tx: Tx) {
    const own = await this.mine(tx);
    return { own, book: await this.books.load(tx, { leaseIds: own.map((o) => o.lease.id) }) };
  }

  private async toSign(tx: Tx, documentId: string | undefined) {
    if (!documentId) return undefined;
    const [row] = await tx.select({ id: signatures.id }).from(signatures).where(and(eq(signatures.documentId, documentId), partyScope(signatures.signerPartyId), isNull(signatures.signedAt)));
    return row?.id;
  }

  async url(tx: Tx, documentId: string | undefined) {
    if (!documentId) return undefined;
    const [doc] = await tx.select().from(documents).where(eq(documents.id, documentId));
    return doc && this.storage.presignDownload(doc.storageKey, doc.name);
  }

  upload(file: { mime: string; sizeBytes: number }) {
    if (!file.mime.startsWith('image/')) throw new AppError('invalid', 'Only photos can be added.');
    return this.storage.presignUpload(file);
  }

  /* ── tenant ────────────────────────────────────────────── */

  tenant(section: string) {
    const today = this.clock.today();
    return this.tx.withTx(async (tx): Promise<object[]> => {
      const { own, book } = await this.book(tx);
      const leaseIds = own.map((o) => o.lease.id);
      switch (section) {
        case 'rent':
          return own.flatMap((o) =>
            v.leaseOpenItems(book, o.lease.id, today).map((i) => ({ id: i.id, ref: book.invoices.find((x) => x.id === i.id)!.ref, kind: i.kind, amount: i.amount, balance: i.balance, dueDate: i.dueDate, status: i.dueDate < today ? 'overdue' : 'due', actions: ['pay', 'payment-plan'] })),
          );
        case 'receipts':
          return v.receipts(book).map((r) => ({ id: r.ref, ref: r.ref, amount: r.amount, date: r.paidOn }));
        case 'lease':
          return Promise.all(
            own.map(async (o) => {
              const documentId = (o.lease.terms as { documentId?: string } | null)?.documentId;
              return {
                id: o.lease.id, unit: `${o.property.name} ${o.unit.label}`, startDate: o.lease.start, endDate: o.lease.end, rent: o.lease.rent, status: o.lease.status,
                url: await this.url(tx, documentId),
                actions: [...((await this.toSign(tx, documentId)) ? ['sign'] : []), ...(o.lease.status === 'active' ? ['renew'] : [])],
              };
            }),
          );
        case 'maintenance': {
          if (!own.length) return [];
          const tickets = await tx.select().from(maintenanceTickets).where(inArray(maintenanceTickets.unitId, own.map((o) => o.unit.id))).orderBy(desc(maintenanceTickets.reportedAt));
          const done = new Set((await find(tx, 'work-orders', eq(R.status, 'done'))).map((w) => w.parentId));
          return tickets.map((t) => ({ id: t.id, title: t.title, priority: t.priority, status: t.status, date: t.reportedAt, actions: done.has(t.id) ? ['sign-off'] : [] }));
        }
        case 'move-out': {
          if (!leaseIds.length) return [];
          const settlements = await find(tx, 'settlements', inArray(R.leaseId, leaseIds));
          return (await find(tx, 'move-outs', inArray(R.leaseId, leaseIds))).map((m) => {
            const s = settlements.find((x) => x.leaseId === m.leaseId);
            return { id: m.id, moveOutDate: m.dueOn, status: s?.status ?? m.status, deposit: s?.data.held, deductions: s ? String(BigInt(s.data.held as string) - s.amount!) : undefined, refund: s?.amount, actions: ['inspection'] };
          });
        }
        case 'utilities':
          return book.invoices
            .filter((i) => v.RECHARGES.includes(i.kind))
            .map((i) => ({ id: i.id, description: i.description ?? i.kind, period: i.period, amount: i.amount, status: v.invoiceBalance(book, i, today).state }));
        default:
          throw new AppError('not-found', 'Not found.');
      }
    });
  }

  private async myLease(tx: Tx, leaseId?: string) {
    const own = await this.mine(tx);
    const found = leaseId ? own.find((o) => o.lease.id === leaseId) : (own.find((o) => o.lease.status === 'active') ?? own[0]);
    return one(found ? [found] : [], 'Lease');
  }

  async tenantCreate(section: string, input: unknown) {
    if (section === 'maintenance') {
      const body = this.parse(bodies.request, input);
      const photo = body.photo ? await this.storage.verifyUpload(body.photo) : undefined;
      return this.tx.withTx(async (tx) => {
        const l = await this.myLease(tx);
        const { ticket } = await this.maintenance.report(systemActor(), { propertyId: l.property.id, unitId: l.unit.id, category: 'other', priority: body.priority === 'normal' ? 'medium' : body.priority, title: body.title, description: body.description, reportedBy: l.tenant.name });
        if (photo) await tx.update(maintenanceTickets).set({ photos: [photo.storageKey] }).where(eq(maintenanceTickets.id, ticket.id));
        return { id: ticket.id, ref: ticket.ref };
      });
    }
    if (section === 'move-out') {
      const body = this.parse(bodies.moveOut, input);
      return this.tx.withTx(async (tx) => {
        const rec = await this.tenancy.request('move-outs', tx, (await this.myLease(tx)).lease.id, body);
        return { id: rec.id };
      });
    }
    throw new AppError('not-found', 'Not found.');
  }

  async tenantAct(section: string, id: string, verb: string, input: unknown, ip?: string) {
    const key = `${section}/${verb}`;
    if (key === 'rent/pay') {
      const body = this.parse(bodies.pay, input);
      const { balance, phone } = await this.tx.withTx(async (tx) => {
        const { own, book } = await this.book(tx);
        const invoice = one(book.invoices.filter((i) => i.id === id), 'Charge');
        const tenant = own.find((o) => o.lease.id === invoice.leaseId)!.tenant;
        return { balance: v.invoiceBalance(book, invoice, this.clock.today()).outstanding, phone: this.books.tenant(tenant).contact.phone };
      });
      const intent = await this.payments.createIntent(systemActor(), { purpose: 'rent-invoice', subject: { type: 'rent-invoice', id }, method: body.method, amount: balance, phone: body.phone || phone });
      await this.payments.start(intent.id);
      return { paymentId: intent.id };
    }
    if (key === 'lease/sign') {
      const body = this.parse(bodies.sign, input);
      const signature = await this.tx.withTx(async (tx) => {
        const l = await this.myLease(tx, id);
        const sig = await this.toSign(tx, (l.lease.terms as { documentId?: string } | null)?.documentId);
        if (!sig) throw new AppError('conflict', 'Nothing to sign.');
        return sig;
      });
      await this.signaturesService.sign(signature, { partyId: AccountContext.require().partyId }, { method: 'typed', name: body.name }, ip);
      return;
    }
    return this.tx.withTx(async (tx) => {
      switch (key) {
        case 'rent/payment-plan': {
          const { book } = await this.book(tx);
          const invoice = one(book.invoices.filter((i) => i.id === id), 'Charge');
          await this.tenancy.request('payment-plans', tx, invoice.leaseId, this.parse(bodies.plan, input));
          return;
        }
        case 'lease/renew': {
          const l = await this.myLease(tx, id);
          await add(tx, 'leads', 'LD', { status: 'new', leaseId: id, unitId: l.unit.id, partyId: l.tenant.partyId, data: { name: l.tenant.name, source: 'website', interest: 'renewal', ...this.parse(bodies.renew, input) } });
          return;
        }
        case 'maintenance/sign-off': {
          const own = await this.mine(tx);
          const [ticket] = await tx.select().from(maintenanceTickets).where(and(eq(maintenanceTickets.id, id), inArray(maintenanceTickets.unitId, own.map((o) => o.unit.id))));
          one(ticket ? [ticket] : [], 'Request');
          const [order] = await find(tx, 'work-orders', eq(R.parentId, id), eq(R.status, 'done'));
          if (!order) throw new AppError('conflict', 'The work is not marked done yet.');
          await patch(tx, order, { status: 'signed-off', data: { signedBy: own[0]!.tenant.name, signOffNote: this.parse(bodies.note, input).note } });
          return;
        }
        case 'move-out/inspection': {
          const rec = await must(tx, 'move-outs', id, true);
          await this.myLease(tx, rec.leaseId!);
          const { date } = this.parse(bodies.date, input);
          if (date < this.clock.today() || date > rec.dueOn!) throw new AppError('invalid', 'Pick a date between today and the move-out date.');
          await patch(tx, rec, { data: { requestedInspection: date } });
          return;
        }
        default:
          throw new AppError('not-found', 'Not found.');
      }
    });
  }

  /* ── landlord ──────────────────────────────────────────── */

  private async owner(tx: Tx) {
    return one(await tx.select().from(landlords).where(partyScope(landlords.partyId)), 'Landlord');
  }

  landlord(section: string) {
    const today = this.clock.today();
    const period = periodOf(today);
    return this.tx.withTx(async (tx): Promise<object[]> => {
      const me = await this.owner(tx);
      const book = await this.books.load(tx, { landlordIds: [me.id] });
      const statement = (p: string) => v.landlordStatement(book, book.landlords[0]!, p, today);
      const names = new Map(book.properties.map((p) => [p.id, p.name]));
      switch (section) {
        case 'portfolio': {
          const now = statement(period);
          const late = v.arrearsRows(book, today);
          return book.properties.map((p) => {
            const o = v.occupancy(book, today, p.id);
            return { id: p.id, name: p.name, units: o.total, occupied: o.occupied, income: now.byProperty.find((r) => r.property.id === p.id)?.collected ?? 0n, arrears: v.sumOf(late.filter((r) => r.propertyId === p.id), (r) => r.balance) };
          });
        }
        case 'statements': {
          const answers = await find(tx, 'statement-responses', partyScope(R.partyId));
          return Array.from({ length: 12 }, (_, i) => periodOf(addMonths(`${period}-01`, -i)))
            .map(statement)
            .filter((s) => s.collected > 0n || s.expensesTotal > 0n)
            .map((s) => {
              const answer = answers.find((a) => a.data.period === s.period);
              const paid = s.payouts.some((p) => p.status === 'paid');
              return { id: s.period, period: s.period, gross: s.collected, fees: s.commission + s.expensesTotal, net: s.collected - s.commission - s.expensesTotal, status: paid ? 'paid' : (answer?.status ?? 'open'), actions: answer ? [] : ['approve', 'query'] };
            });
        }
        case 'approvals':
          return (await find(tx, 'approvals', partyScope(R.partyId))).map((a) => ({ id: a.id, title: a.data.title, property: a.data.property, amount: a.amount, status: a.status, date: a.createdAt, actions: a.status === 'pending' ? ['approve', 'reject'] : [] }));
        case 'documents': {
          if (!book.properties.length) return [];
          const records = [...(await find(tx, 'expenses', inArray(R.propertyId, [...names.keys()]))), ...(await find(tx, 'compliance', inArray(R.propertyId, [...names.keys()])))];
          return records.map((r) => ({ id: r.id, name: (r.data.description ?? `${r.data.type} ${r.data.number ?? ''}`) as string, property: names.get(r.propertyId!), date: r.dueOn ?? r.createdAt }));
        }
        case 'tax': {
          const year = Number(today.slice(0, 4));
          return Promise.all([year, year - 1].map(async (y) => ({ id: String(y), ...(await this.owners.taxSummary(me.id, y)) })));
        }
        default:
          throw new AppError('not-found', 'Not found.');
      }
    });
  }

  landlordAct(section: string, id: string, verb: string, input: unknown) {
    return this.tx.withTx(async (tx) => {
      const me = await this.owner(tx);
      const body = this.parse(bodies.note, input);
      if (section === 'statements' && (verb === 'approve' || verb === 'query')) {
        const period = this.parse(z.string().regex(/^\d{4}-\d{2}$/), id);
        await add(tx, 'statement-responses', 'SR', { status: verb === 'approve' ? 'approved' : 'queried', partyId: me.partyId, key: `${me.id}|${period}`, data: { period, reason: body.reason } });
        return;
      }
      if (section === 'approvals' && (verb === 'approve' || verb === 'reject')) {
        const rec = await must(tx, 'approvals', id, true);
        if (rec.partyId !== AccountContext.require().partyId) throw new AppError('not-found', 'Request not found.');
        if (rec.status !== 'pending') throw new AppError('conflict', 'Already answered.');
        await patch(tx, rec, await this.upkeep.decide(tx, rec, verb === 'approve', body.note ?? body.reason));
        return;
      }
      throw new AppError('not-found', 'Not found.');
    });
  }

  /* ── contractor ────────────────────────────────────────── */

  contractor(section: string) {
    if (section !== 'work-orders' && section !== 'quote-requests') throw new AppError('not-found', 'Not found.');
    return this.tx.withTx(async (tx) => {
      const recs = await find(tx, section === 'work-orders' ? 'work-orders' : 'quotes', partyScope(R.partyId));
      return recs.map((r) => ({ id: r.id, ref: r.ref, title: r.data.title, amount: r.amount, status: r.status, date: addDays(r.createdAt.toISOString().slice(0, 10), 0), actions: r.status === 'issued' ? ['done'] : r.status === 'requested' ? ['submit'] : [] }));
    });
  }

  contractorAct(section: string, id: string, verb: string, input: unknown) {
    return this.tx.withTx(async (tx) => {
      const kind = section === 'work-orders' && verb === 'done' ? 'work-orders' : section === 'quote-requests' && verb === 'submit' ? 'quotes' : undefined;
      if (!kind) throw new AppError('not-found', 'Not found.');
      const rec = await must(tx, kind, id, true);
      if (rec.partyId !== AccountContext.require().partyId) throw new AppError('not-found', 'Not found.');
      if (rec.status !== (kind === 'quotes' ? 'requested' : 'issued')) throw new AppError('conflict', 'Already done.');
      if (kind === 'quotes') {
        const body = this.parse(bodies.quote, input);
        await patch(tx, rec, { status: 'submitted', amount: BigInt(body.amount), data: body });
      } else {
        // shortcut: the account screen sends no photos; verify them in storage (outside this transaction) if it starts to.
        const { photos: _, ...done } = this.parse(workDone, input);
        await patch(tx, rec, { status: 'done', ...this.upkeep.done(rec, done) });
      }
    });
  }
}
