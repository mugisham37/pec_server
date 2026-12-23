/** Lease signing, condition reports, deposit settlement, notices, sub-lets, payment plans, collections, move-outs, inspections (flows 2, 4, 8, 9). */
import { Injectable } from '@nestjs/common';
import { and, eq, inArray } from 'drizzle-orm';
import { z } from 'zod';
import { CommsService } from '../../comms/comms.service.js';
import type { Tx } from '../../database/database.module.js';
import { leases, rentInvoices, rentPayments, tenants } from '../../database/schema/real-estate.js';
import { rentalRecords as R } from '../../database/schema/rentals.js';
import { documentTemplates, signatures } from '../../database/schema/templates.js';
import { TxService } from '../../database/tx.service.js';
import { addDays, addMonths, daysBetween, periodOf } from '../../domain/dates.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import { PaymentsService } from '../../payments/payments.service.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { StorageService } from '../../shared/storage/storage.service.js';
import { uuidv7 } from '../../shared/ids.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { SignaturesService } from '../../templates/signatures.service.js';
import { renderHtml } from '../../templates/templates.rules.js';
import { syncWorkItem } from '../../work/work-sync.js';
import { BookRepository } from '../book.repository.js';
import { DEPT, payAccount } from '../common.js';
import { LeasesService } from '../leases.service.js';
import { MaintenanceService } from '../maintenance.service.js';
import * as v from '../views.js';
import { add, big, find, must, patch, rwf, systemActor, type Rec } from './records.js';
import { day, leaseOf, lines, req, str, termsOf, unitOf } from './shared.js';
import type { Register } from './types.js';

const LEASE_TEMPLATE = `<h1>Lease {{ref}}</h1>
<p>Between PEC Ltd, for the owner, and <b>{{tenant}}</b>.</p>
<p>Premises: {{unit}}, {{property}}, {{address}}.</p>
<p>Term: {{start}} to {{end}}. Rent: {{rent}} RWF per month, due on day {{dueDay}}. Deposit: {{deposit}} RWF.</p>
<p>Notice period: {{noticeDays}} days. {{breakClause}}</p>
<p>{{escalation}}</p><p>{{guarantor}}</p>`;

/** Days overdue at which a case reaches each stage. */
export const STAGES = [
  ['reminder', 3],
  ['demand', 14],
  ['final-notice', 30],
  ['legal', 45],
] as const;
export const stageFor = (daysLate: number) => STAGES.filter(([, d]) => daysLate >= d).at(-1)?.[0];

/** Minimum days between sending and the date a notice takes effect. */
export const noticeDays = (type: string, leaseNotice = 30) => ({ vacate: leaseNotice, 'rent-change': 60, inspection: 2, entry: 1, general: 0 })[type] ?? 0;

/** Deductions come out of the deposit in order: unpaid charges first, then damage; the rest is refunded. */
export function settle(held: bigint, unpaid: bigint, damage: bigint) {
  const paidArrears = unpaid < held ? unpaid : held;
  const kept = damage < held - paidArrears ? damage : held - paidArrears;
  return { paidArrears, kept, refund: held - paidArrears - kept, stillOwed: unpaid - paidArrears + damage - kept };
}

const deductions = z.preprocess(
  // `Broken window: 20000` per line, or structured rows.
  (v) => (typeof v === 'string' ? v.split('\n').filter((l) => l.trim()).map((l) => ({ label: l.slice(0, l.lastIndexOf(':')).trim(), amount: l.slice(l.lastIndexOf(':') + 1).replace(/[\s,]/g, '') })) : v),
  z.array(z.object({ label: req, amount: rwf })).max(50),
);
/** `Kitchen: good, new sink` per line, or structured rows from the field app. */
const rooms = z.preprocess(
  (v) => (typeof v === 'string' ? v.split('\n').filter((l) => l.trim()).map((l) => ({ name: l.split(':')[0]!.trim(), condition: l.split(':').slice(1).join(':').trim() })) : v),
  z.array(z.object({ name: req, condition: str.default(''), note: str.optional(), photos: z.array(z.string()).optional() })).max(100),
);

@Injectable()
export class TenancyService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly comms: CommsService,
    private readonly ledger: LedgerService,
    private readonly payments: PaymentsService,
    private readonly storage: StorageService,
    private readonly signaturesService: SignaturesService,
    private readonly books: BookRepository,
    private readonly leasesService: LeasesService,
    private readonly maintenance: MaintenanceService,
    private readonly audit: AuditService,
  ) {}

  /* ── lease signing ─────────────────────────────────────── */

  async sendForSignature(user: SessionUser, ref: string) {
    const { l, template, staff } = await this.tx.withTx(async (tx) => ({
      l: await leaseOf(tx, ref),
      template: (await tx.select().from(documentTemplates).where(and(eq(documentTemplates.kind, 'lease'), eq(documentTemplates.active, true))).limit(1))[0],
      staff: user.userId,
    }));
    if (l.lease.status !== 'draft') throw new AppError('conflict', 'Only a draft lease is sent for signature.');
    const terms = termsOf(l.lease);
    const guarantor = (l.lease.terms as { guarantor?: { name: string } } | null)?.guarantor;
    const data = {
      ref: l.lease.ref, tenant: l.tenant.name, unit: l.unit.label, property: l.property.name, address: l.property.address, start: l.lease.start, end: l.lease.end,
      rent: (l.lease.rent + (l.lease.serviceCharge ?? 0n)).toLocaleString('en-US'), dueDay: l.lease.dueDay, deposit: l.lease.deposit.toLocaleString('en-US'),
      noticeDays: terms.noticeDays ?? 30, breakClause: terms.breakClause ?? '',
      escalation: terms.escalation ? `The rent rises by ${terms.escalation.value}${terms.escalation.type === 'percent' ? '%' : ' RWF'} on each anniversary.` : '',
      guarantor: guarantor ? `Guarantor: ${guarantor.name}.` : '',
    };
    const name = `Lease ${l.lease.ref} ${uuidv7().slice(-6)}.html`;
    const upload = await this.storage.put(Buffer.from(renderHtml(name, template?.body ?? LEASE_TEMPLATE, data)), 'text/html');
    return this.tx.withTx(async (tx) => {
      const doc = await this.storage.createDocument(tx, upload, { name, folder: 'contracts', link: { entityType: 'lease', entityId: l.lease.id } });
      await this.signaturesService.request(user, { documentId: doc!.id, signers: [{ partyId: l.tenant.partyId!, name: l.tenant.name }, { userId: staff, name: 'PEC Ltd' }] });
      await tx.update(leases).set({ terms: { ...(l.lease.terms as object), documentId: doc!.id } }).where(eq(leases.id, l.lease.id));
      await this.comms.send('notice.lease', { partyId: l.tenant.partyId! }, { body: `your lease ${l.lease.ref} is ready to sign in your account.` }, { type: 'lease', id: l.lease.id });
      return { documentId: doc!.id };
    });
  }

  /** Both signatures in: charges are raised, the holding deposit counts towards the deposit, the listing closes. */
  activate(user: SessionUser, ref: string) {
    return this.tx.withTx(async (tx) => {
      const l = await leaseOf(tx, ref);
      const documentId = termsOf(l.lease).documentId;
      const signed = documentId ? await tx.select({ at: signatures.signedAt }).from(signatures).where(eq(signatures.documentId, documentId)) : [];
      if (!signed.length || signed.some((s) => !s.at)) throw new AppError('conflict', 'Both sides must sign first.');
      const lease = await this.leasesService.activate(user, l.lease.id);
      await this.applyHolding(tx, user.userId, lease.id);
      for (const listing of await find(tx, 'listings', eq(R.unitId, lease.unitId), eq(R.status, 'published'))) await patch(tx, listing, { status: 'let' });
      return { ref: lease.ref, status: lease.status };
    });
  }

  private async applyHolding(tx: Tx, userId: string, leaseId: string) {
    const [application] = await find(tx, 'applications', eq(R.leaseId, leaseId));
    const paid = big(application?.data.holdingPaid);
    const [invoice] = await tx.select().from(rentInvoices).where(and(eq(rentInvoices.leaseId, leaseId), eq(rentInvoices.kind, 'deposit')));
    if (!paid || !invoice) return;
    // The money is already in the deposit account: only the charge is marked paid.
    await tx.insert(rentPayments).values({ companyId: CompanyContext.require().companyId, createdBy: userId, ref: application!.ref, leaseId, rentInvoiceId: invoice.id, amount: paid < invoice.amount ? paid : invoice.amount, method: 'momo', paidAt: this.clock.now(), reference: application!.ref, note: 'Holding deposit' });
  }

  /* ── deposit settlement ────────────────────────────────── */

  private async money(tx: Tx, leaseId: string) {
    const book = await this.books.load(tx, { leaseIds: [leaseId] });
    const today = this.clock.today();
    const deposit = new Set(book.invoices.filter((i) => i.kind === 'deposit').map((i) => i.id));
    const held = v.sumOf(book.payments.filter((p) => deposit.has(p.rentInvoiceId)), (p) => p.amount);
    const open = v.leaseOpenItems(book, leaseId, today).filter((i) => i.kind !== 'deposit');
    return { held, open, unpaid: v.sumOf(open, (i) => i.balance) };
  }

  private async book(tx: Tx, user: SessionUser, rec: Rec) {
    assertCan(user, 'transactions', 'approve');
    const { held, open } = await this.money(tx, rec.leaseId!);
    const split = settle(held, v.sumOf(open, (i) => i.balance), v.sumOf(rec.data.deductions as { amount: string }[], (d) => BigInt(d.amount)));
    const date = this.clock.today();
    const source = { type: 'deposit-settlement', id: rec.id, ref: rec.ref };
    const move = (code: string, amount: bigint, memo: string) => this.ledger.post(tx, { date, memo, source, lines: [{ account: LEDGER.deposits, debit: amount, departmentId: DEPT }, { account: code, credit: amount, departmentId: DEPT }] });
    if (split.paidArrears > 0n) {
      await move(LEDGER.rent, split.paidArrears, `Arrears from deposit ${rec.ref}`);
      await tx.insert(rentPayments).values(
        v.allocate(open, split.paidArrears).map((a) => ({ companyId: rec.companyId, createdBy: user.userId, ref: rec.ref, leaseId: rec.leaseId!, rentInvoiceId: a.item.id, amount: a.amount, method: 'bank' as const, paidAt: this.clock.now(), reference: rec.ref, note: 'From deposit' })),
      );
    }
    if (split.kept > 0n) await move(LEDGER.otherIncome, split.kept, `Deductions from deposit ${rec.ref}`);
    return { status: split.refund > 0n ? 'approved' : 'paid', amount: split.refund, data: { held: String(held), ...Object.fromEntries(Object.entries(split).map(([k, n]) => [k, String(n)])), approvedBy: user.userId } };
  }

  /** Refund money left through the bank or a provider. */
  async refunded(tx: Tx, id: string, booking: { accountId: string; method: string; reference: string }, amount: bigint) {
    const rec = await must(tx, 'settlements', id, true);
    if (rec.status !== 'approved') throw new AppError('conflict', 'This settlement is not waiting for a refund.');
    await this.ledger.moveMoney(tx, { accountId: booking.accountId, amount, direction: 'out', ledgerCode: LEDGER.deposits, departmentId: DEPT, date: this.clock.today(), memo: `Deposit refund ${rec.ref}`, source: { type: 'deposit-settlement', id: rec.id, ref: rec.ref }, reference: booking.reference, method: booking.method as 'bank' });
    await patch(tx, rec, { status: 'paid' });
  }

  /* ── registers ─────────────────────────────────────────── */

  private async ofLease(tx: Tx, key: string) {
    const l = await leaseOf(tx, key);
    return { l, columns: { leaseId: l.lease.id, unitId: l.unit.id, propertyId: l.property.id, partyId: l.tenant.partyId } };
  }

  async sendNotice(tx: Tx, rec: Rec) {
    const { l } = await this.ofLease(tx, rec.leaseId!);
    const type = rec.data.type as string;
    const need = noticeDays(type, termsOf(l.lease).noticeDays);
    if (daysBetween(this.clock.today(), rec.dueOn!) < need) throw new AppError('invalid', `This notice needs at least ${need} days.`);
    const event = type === 'vacate' ? 'notice.vacate' : type === 'rent-change' ? 'notice.rent-change' : 'notice.lease';
    const messageIds = await this.comms.send(event, { partyId: rec.partyId! }, { name: l.tenant.name, body: `${rec.data.body} (effective ${rec.dueOn})` }, { type: 'notice', id: rec.id });
    return { status: 'sent', at: this.clock.now(), data: { messageIds } };
  }

  /** One letter per stage, logged on the case. */
  async letter(tx: Tx, rec: Rec, stage: string, note?: string) {
    const { l } = await this.ofLease(tx, rec.leaseId!);
    const text = {
      reminder: `your rent for ${l.unit.label} is overdue. Please pay from your account.`,
      demand: `formal demand: the overdue rent on lease ${l.lease.ref} must be paid within 7 days.`,
      'final-notice': `final notice: pay the arrears on lease ${l.lease.ref} within 7 days or the matter goes to legal action.`,
      legal: `the arrears on lease ${l.lease.ref} have been handed over for legal action.`,
    }[stage]!;
    await this.comms.send('notice.lease', { partyId: l.tenant.partyId! }, { name: l.tenant.name, body: text }, { type: 'collection', id: rec.id });
    const log = [...((rec.data.log as object[]) ?? []), { on: this.clock.today(), stage, note: note ?? text }];
    return { status: stage, data: { log } };
  }

  registers(): Record<string, Register> {
    const leaseKey = z.string().min(3).max(60);
    return {
      'condition-reports': {
        prefix: 'CR',
        status: 'draft',
        schema: z.object({ leaseId: leaseKey, type: z.enum(['move-in', 'move-out']), rooms, electricity: str.optional(), water: str.optional(), keys: z.coerce.number().int().min(0).default(0), photos: z.array(z.string()).optional() }),
        create: async ({ tx, body }) => {
          const { columns } = await this.ofLease(tx, body.leaseId);
          if (body.type === 'move-out') {
            const [moveIn] = (await find(tx, 'condition-reports', eq(R.leaseId, columns.leaseId))).filter((r) => r.data.type === 'move-in');
            body.moveIn = moveIn && { rooms: moveIn.data.rooms, electricity: moveIn.data.electricity, water: moveIn.data.water, keys: moveIn.data.keys };
          }
          return { ...columns, key: `${columns.leaseId}|${body.type}` };
        },
        actions: {
          sign: { from: ['draft'], to: 'signed', schema: z.object({ tenantName: req }), run: async ({ user, body }) => ({ data: { signedBy: { tenant: body.tenantName, staff: user.userId, on: this.clock.today() } } }) },
        },
      },
      settlements: {
        prefix: 'DS',
        status: 'draft',
        schema: z.object({ leaseId: leaseKey, deductions: deductions.default([]) }),
        create: async ({ tx, body }) => {
          const { columns } = await this.ofLease(tx, body.leaseId);
          const { held, unpaid } = await this.money(tx, columns.leaseId);
          const split = settle(held, unpaid, v.sumOf(body.deductions as { amount: string }[], (d) => BigInt(d.amount)));
          Object.assign(body, { held: String(held), unpaid: String(unpaid), refund: String(split.refund) });
          return { ...columns, amount: split.refund, key: columns.leaseId };
        },
        actions: {
          submit: { from: ['draft'], to: 'pending-approval' },
          approve: { from: ['pending-approval'], finance: true, run: async ({ tx, user, rec }) => this.book(tx, user, rec) },
          pay: {
            from: ['approved'],
            finance: true,
            schema: z.object({ method: z.enum(['momo', 'airtel', 'bank', 'cash']), accountId: z.uuid().optional(), phone: str.optional(), reference: str.optional() }),
            run: async ({ tx, user, rec, body }) => {
              const subject = { type: 'deposit-settlement', id: rec.id };
              if (body.method === 'bank' || body.method === 'cash') {
                await this.payments.recordManual(user, { purpose: 'payout', subject, channel: body.method, accountId: body.accountId, reference: body.reference } as unknown as Parameters<PaymentsService['recordManual']>[1]);
                return;
              }
              const [tenant] = await tx.select().from(tenants).where(eq(tenants.partyId, rec.partyId!)).limit(1);
              const phone = body.phone ?? (tenant ? this.books.tenant(tenant).contact.phone : undefined);
              const intent = await this.payments.createIntent(user, { purpose: 'payout', subject, method: body.method, phone, accountId: body.accountId });
              await this.payments.start(intent.id);
            },
          },
        },
      },
      notices: {
        prefix: 'NT',
        status: 'draft',
        schema: z.object({ leaseId: leaseKey, type: z.enum(['vacate', 'rent-change', 'inspection', 'entry', 'general']), body: req, effectiveOn: day }),
        create: async ({ tx, body }) => ({ ...(await this.ofLease(tx, body.leaseId)).columns, dueOn: body.effectiveOn }),
        actions: {
          send: { from: ['draft'], run: async ({ tx, rec }) => this.sendNotice(tx, rec) },
          acknowledge: { from: ['sent'], to: 'acknowledged', schema: z.object({ proof: req }), run: async ({ body }) => ({ data: { proof: body.proof, acknowledgedOn: this.clock.today() } }) },
        },
      },
      sublets: {
        prefix: 'SL',
        status: 'requested',
        schema: z.object({ leaseId: leaseKey, subtenant: req, phone: str.optional(), reason: req }),
        create: async ({ tx, body }) => (await this.ofLease(tx, body.leaseId)).columns,
        actions: { approve: { from: ['requested'], to: 'approved' }, reject: { from: ['requested'], to: 'rejected' } },
      },
      'payment-plans': {
        prefix: 'PP',
        status: 'requested',
        schema: z.object({ leaseId: leaseKey, instalments: z.coerce.number().int().min(2).max(24), reason: str.optional() }),
        create: async ({ tx, body }) => this.plan(tx, body.leaseId, body),
        actions: { approve: { from: ['requested'], to: 'active' }, reject: { from: ['requested'], to: 'rejected' }, complete: { from: ['active'], to: 'completed' }, broken: { from: ['active'], to: 'broken' } },
      },
      collections: {
        prefix: 'COL',
        status: 'reminder',
        schema: z.object({ leaseId: leaseKey }),
        create: async ({ tx, body }) => {
          const { columns } = await this.ofLease(tx, body.leaseId);
          return { ...columns, key: columns.leaseId };
        },
        actions: {
          advance: {
            from: STAGES.slice(0, -1).map((s) => s[0]),
            run: async ({ tx, rec }) => this.letter(tx, rec, STAGES[STAGES.findIndex((s) => s[0] === rec.status) + 1]![0]),
          },
          note: { schema: z.object({ note: req }), run: async ({ rec, body }) => ({ data: { log: [...((rec.data.log as object[]) ?? []), { on: this.clock.today(), note: body.note }] } }) },
          close: { to: 'closed', run: async () => ({ key: null }) },
        },
      },
      'move-outs': {
        prefix: 'MO',
        status: 'requested',
        schema: z.object({ leaseId: leaseKey, moveOutDate: day, reason: req }),
        create: async ({ tx, body }) => this.moveOut(tx, body.leaseId, body),
        actions: {
          acknowledge: {
            from: ['requested'],
            to: 'acknowledged',
            run: async ({ tx, user, rec }) => {
              await this.leasesService.end(user, (await leaseOf(tx, rec.leaseId!)).lease.ref, { moveOut: rec.dueOn!, reason: rec.data.reason as string, by: 'tenant' });
            },
          },
          inspection: { schema: z.object({ date: day }), run: async ({ tx, user, rec, body }) => this.bookExit(tx, user.userId, rec, body.date) },
          'turned-around': {
            from: ['acknowledged'],
            to: 'closed',
            run: async ({ tx, rec }) => {
              for (const listing of await find(tx, 'listings', eq(R.unitId, rec.unitId!), inArray(R.status, ['let', 'unpublished']))) await patch(tx, listing, { status: 'published' });
            },
          },
        },
      },
      inspections: {
        prefix: 'IN',
        status: 'scheduled',
        schema: z.object({ unitId: z.uuid().optional(), leaseId: leaseKey.optional(), type: z.enum(['move-in', 'periodic', 'move-out']), date: day, assigneeId: z.uuid().optional(), checklist: lines.default([]) }),
        create: async ({ tx, user, body }) => this.inspection(tx, user.userId, body),
        actions: {
          complete: {
            from: ['scheduled'],
            to: 'done',
            schema: z.object({ score: z.coerce.number().int().min(1).max(5), notes: str.optional(), findings: lines.default([]), photos: z.array(z.string()).optional() }),
            run: async ({ tx, user, rec, body }) => {
              for (const finding of body.findings as string[]) {
                await this.maintenance.report(user, { propertyId: rec.propertyId!, unitId: rec.unitId ?? undefined, category: 'other', priority: 'medium', title: finding.slice(0, 120).padEnd(3, '.'), description: `From inspection ${rec.ref}` });
              }
              await syncWorkItem(tx, this.work(rec, 'done'));
              return { data: { result: body } };
            },
          },
          cancel: { from: ['scheduled'], to: 'cancelled', run: async ({ tx, rec }) => void (await syncWorkItem(tx, this.work(rec, 'cancelled'))) },
        },
      },
    };
  }

  private work(rec: Pick<Rec, 'companyId' | 'id' | 'ref' | 'data' | 'assigneeId' | 'dueOn'>, status: 'open' | 'assigned' | 'done' | 'cancelled') {
    return { companyId: rec.companyId, entityType: 'inspection', entityId: rec.id, type: 'inspection' as const, title: `${rec.data.type} inspection ${rec.ref}`, departmentId: DEPT, assigneeUserId: rec.assigneeId, dueAt: rec.dueOn ? new Date(`${rec.dueOn}T09:00:00+02:00`) : null, status };
  }

  private async inspection(tx: Tx, userId: string, body: { unitId?: string; leaseId?: string; type: string; date: string; assigneeId?: string; checklist: string[] }) {
    const columns = body.leaseId ? (await this.ofLease(tx, body.leaseId)).columns : await unitOf(tx, body.unitId ?? '').then((u) => ({ unitId: u.unit.id, propertyId: u.property.id, partyId: null, leaseId: null }));
    const assigneeId = body.assigneeId ?? userId;
    const values = { ...columns, assigneeId, dueOn: body.date };
    if (columns.partyId) await this.comms.send('notice.lease', { partyId: columns.partyId }, { body: `a ${body.type} inspection is planned on ${body.date}.` });
    return values;
  }

  private async bookExit(tx: Tx, userId: string, rec: Rec, date: string) {
    const body = { type: 'move-out', date, checklist: [] };
    const values = await this.inspection(tx, userId, { ...body, leaseId: rec.leaseId! });
    const row = await add(tx, 'inspections', 'IN', { status: 'scheduled', ...values, data: body });
    await syncWorkItem(tx, this.work(row, 'assigned'));
    return { data: { inspectionOn: date, inspectionRef: row.ref } };
  }

  /** Inspections created through the register get their work item here. */
  async afterCreate(tx: Tx, kind: string, rec: Rec) {
    if (kind === 'inspections') await syncWorkItem(tx, this.work(rec, 'assigned'));
  }

  async plan(tx: Tx, leaseKey: string, body: Record<string, unknown> & { instalments: number }) {
    const { columns } = await this.ofLease(tx, leaseKey);
    const { unpaid } = await this.money(tx, columns.leaseId);
    if (!unpaid) throw new AppError('conflict', 'Nothing is owed on this lease.');
    const n = BigInt(body.instalments);
    const today = this.clock.today();
    body.schedule = Array.from({ length: body.instalments }, (_, i) => ({ dueOn: addMonths(today, i + 1), amount: String(unpaid / n + (i === 0 ? unpaid % n : 0n)) }));
    return { ...columns, amount: unpaid };
  }

  async moveOut(tx: Tx, leaseKey: string, body: { moveOutDate: string }) {
    const { l, columns } = await this.ofLease(tx, leaseKey);
    const terms = termsOf(l.lease);
    const earliest = addDays(this.clock.today(), terms.noticeDays ?? 30);
    if (body.moveOutDate < earliest) throw new AppError('invalid', `Notice is ${terms.noticeDays ?? 30} days: the earliest move-out date is ${earliest}.`);
    // Leaving early without a break clause is for staff to agree before acknowledging.
    Object.assign(body, { earlyExit: periodOf(body.moveOutDate) < periodOf(l.lease.end) && !terms.breakClause });
    return { ...columns, dueOn: body.moveOutDate, key: columns.leaseId };
  }

  /** For callers without a staff user (the account). */
  request(register: string, tx: Tx, leaseId: string, body: Record<string, unknown>) {
    const def = this.registers()[register]!;
    return (async () => {
      const columns = await def.create!({ tx, user: systemActor(), body: { ...body, leaseId } });
      return add(tx, register, def.prefix, { status: def.status, ...columns, data: body });
    })();
  }
}
