/** Company billing (plan §11, S158): plans, monthly invoices, payment through payment intents, suspension after grace. Off until switched on. */
import { Injectable, type OnModuleInit } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, lt, ne } from 'drizzle-orm';
import type { z } from 'zod';
import { CommsService } from '../comms/comms.service.js';
import type { Database, Tx } from '../database/database.module.js';
import { billingPlans, companies, companyInvoices, platformSettings, users } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { addDays } from '../domain/dates.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { PaymentPurposeRegistry } from '../payments/purpose.js';
import { PaymentsService } from '../payments/payments.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { CacheBus } from '../shared/cache-bus.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { PlatformAuditService } from '../shared/platform-audit.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { billingPlanSchema, billingRequestSchema, billingSettingsSchema } from './platform.schemas.js';

export type BillingSettings = { enabled: boolean; billingCompanyId: string | null; graceDays: number };
const DEFAULTS: BillingSettings = { enabled: false, billingCompanyId: null, graceDays: 14 };
/** Days a company has to pay before its grace period starts. */
const TERMS = 7;

export const pastGrace = (dueOn: string, graceDays: number, today: string) => addDays(dueOn, graceDays) < today;

@Injectable()
export class CompanyBillingService implements OnModuleInit {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly ledger: LedgerService,
    private readonly purposes: PaymentPurposeRegistry,
    private readonly payments: PaymentsService,
    private readonly comms: CommsService,
    private readonly audit: PlatformAuditService,
    private readonly bus: CacheBus,
  ) {}

  onModuleInit() {
    this.purposes.register({
      purposes: ['invoice'],
      // Only the platform routes create these; staff cannot (their schema has no `invoice`).
      authorize: () => {},
      describe: async (tx, subject) => {
        const { billingCompanyId } = await this.settings(tx);
        if (subject.type !== 'company-invoice' || billingCompanyId !== CompanyContext.require().companyId) throw new AppError('forbidden', 'Not a company invoice.');
        const [invoice] = await tx.select().from(companyInvoices).where(eq(companyInvoices.id, subject.id!));
        if (!invoice || invoice.status !== 'issued') throw new AppError('conflict', 'This invoice is not waiting for payment.');
        return { amount: invoice.amount, direction: 'in' as const, label: `Invoice ${invoice.ref}` };
      },
      apply: async (tx, intent, _actor, booking) => {
        const [invoice] = await tx.update(companyInvoices).set({ status: 'paid', paidAt: this.clock.now() }).where(and(eq(companyInvoices.id, intent.subjectId!), eq(companyInvoices.status, 'issued'))).returning();
        if (!invoice) throw new AppError('conflict', 'This invoice is not waiting for payment.');
        await this.ledger.moveMoney(tx, { accountId: booking.accountId, amount: intent.amount, direction: 'in', ledgerCode: LEDGER.otherIncome, date: this.clock.today(), memo: `Company invoice ${invoice.ref}`, source: { type: 'company-invoice', id: invoice.id, ref: invoice.ref }, reference: booking.reference, method: booking.method });
      },
    });
  }

  async settings(db: Database | Tx = this.db): Promise<BillingSettings> {
    const [row] = await db.select().from(platformSettings).where(eq(platformSettings.key, 'billing'));
    return { ...DEFAULTS, ...(row?.value as Partial<BillingSettings> | undefined) };
  }

  private log(me: SessionUser, action: 'create' | 'update', summary: string, companyId?: string) {
    return this.audit.record({ actorId: me.impersonating?.platformUserId ?? me.userId, action, entity: 'billing', entityId: companyId ?? 'billing', companyId, summary });
  }

  async saveSettings(me: SessionUser, input: z.output<typeof billingSettingsSchema>) {
    if (input.enabled && !input.billingCompanyId) throw new AppError('invalid', 'Choose the company that collects the money.');
    await this.db.insert(platformSettings).values({ key: 'billing', value: input }).onConflictDoUpdate({ target: platformSettings.key, set: { value: input, updatedAt: this.clock.now() } });
    await this.log(me, 'update', `Company billing ${input.enabled ? 'on' : 'off'}, ${input.graceDays} days of grace`);
    return this.settings();
  }

  plans() {
    return this.db.select().from(billingPlans).orderBy(billingPlans.code);
  }

  async savePlan(me: SessionUser, input: z.output<typeof billingPlanSchema>) {
    const values = { ...input, monthly: BigInt(input.monthly), updatedAt: this.clock.now() };
    await this.db.insert(billingPlans).values(values).onConflictDoUpdate({ target: billingPlans.code, set: values });
    await this.log(me, 'update', `Plan ${input.code}: ${input.monthly} RWF a month`);
  }

  /** shortcut: the newest 200; page by period once there are more. */
  invoices() {
    return this.db
      .select({ id: companyInvoices.id, ref: companyInvoices.ref, company: companies.name, companyStatus: companies.status, period: companyInvoices.period, plan: companyInvoices.plan, amount: companyInvoices.amount, dueOn: companyInvoices.dueOn, status: companyInvoices.status, paidAt: companyInvoices.paidAt })
      .from(companyInvoices)
      .innerJoin(companies, eq(companies.id, companyInvoices.companyId))
      .orderBy(desc(companyInvoices.period), companies.name)
      .limit(200);
  }

  async request(me: SessionUser, id: string, input: z.output<typeof billingRequestSchema>) {
    const { billingCompanyId, enabled } = await this.settings();
    if (!enabled || !billingCompanyId) throw new AppError('conflict', 'Company billing is off.');
    return CompanyContext.run({ companyId: billingCompanyId, userId: me.userId }, async () => {
      const actor = { ...me, companyId: billingCompanyId };
      const intent = await this.payments.createIntent(actor, { purpose: 'invoice', subject: { type: 'company-invoice', id }, method: input.method, phone: input.phone });
      await this.payments.start(intent.id);
      return { paymentId: intent.id };
    });
  }

  async void(me: SessionUser, id: string) {
    const [invoice] = await this.db.update(companyInvoices).set({ status: 'void' }).where(and(eq(companyInvoices.id, id), eq(companyInvoices.status, 'issued'))).returning();
    if (!invoice) throw new AppError('conflict', 'Only an open invoice can be voided.');
    await this.log(me, 'update', `Voided invoice ${invoice.ref}`, invoice.companyId);
    await this.enforce();
  }

  /** The scheduled job: cross-company, safe to repeat. */
  async run() {
    const settings = await this.settings();
    if (settings.enabled) await this.generate(settings);
    // Runs when billing is off too, so switching it off lets suspended companies back in.
    await this.enforce();
  }

  private async generate({ billingCompanyId }: BillingSettings) {
    const today = this.clock.today();
    const period = today.slice(0, 7);
    const due = await this.db
      .select({ companyId: companies.id, plan: billingPlans.code, amount: billingPlans.monthly })
      .from(companies)
      .innerJoin(billingPlans, eq(billingPlans.code, companies.plan))
      .where(and(eq(companies.status, 'active'), eq(billingPlans.active, true), ne(companies.id, billingCompanyId!)));
    for (const d of due.filter((x) => x.amount > 0n)) {
      const [invoice] = await this.db
        .insert(companyInvoices)
        .values({ ...d, period, ref: `PI-${period}-${d.companyId.slice(-8).toUpperCase()}`, dueOn: addDays(today, TERMS) })
        .onConflictDoNothing()
        .returning();
      if (!invoice) continue;
      await CompanyContext.run({ companyId: d.companyId }, async () => {
        const [ceo] = await this.db.select({ id: users.id }).from(users).where(and(eq(users.companyId, d.companyId), eq(users.role, 'ceo'), eq(users.status, 'active')));
        if (ceo) await this.comms.send('notice.general', { userId: ceo.id }, { title: `Invoice ${invoice.ref}`, body: `your PEC plan for ${period} is ${d.amount.toLocaleString('en-US')} RWF, due ${invoice.dueOn}.` });
      });
    }
  }

  private async enforce() {
    const { enabled, graceDays } = await this.settings();
    const today = this.clock.today();
    const open = await this.db.select().from(companyInvoices).where(and(eq(companyInvoices.status, 'issued'), lt(companyInvoices.dueOn, today)));
    const late = new Set(enabled ? open.filter((i) => pastGrace(i.dueOn, graceDays, today)).map((i) => i.companyId) : []);
    let changed = false;
    for (const companyId of late) {
      const [row] = await this.db.update(companies).set({ status: 'suspended', suspendedAt: this.clock.now() }).where(and(eq(companies.id, companyId), eq(companies.status, 'active'))).returning();
      if (!row) continue;
      changed = true;
      await this.db.update(companyInvoices).set({ suspended: true }).where(and(eq(companyInvoices.companyId, companyId), eq(companyInvoices.status, 'issued')));
      await this.audit.record({ actorId: companyId, action: 'update', entity: 'company', entityId: companyId, companyId, summary: `Suspended ${row.name}: invoice unpaid past the grace period` });
    }
    // Back in once nothing that suspended them is still owed. A suspension a person made carries no flag and stays.
    for (const { companyId } of await this.db.selectDistinct({ companyId: companyInvoices.companyId }).from(companyInvoices).where(eq(companyInvoices.suspended, true))) {
      if (late.has(companyId)) continue;
      const [row] = await this.db.update(companies).set({ status: 'active', suspendedAt: null }).where(and(eq(companies.id, companyId), eq(companies.status, 'suspended'))).returning();
      await this.db.update(companyInvoices).set({ suspended: false }).where(eq(companyInvoices.companyId, companyId));
      if (!row) continue;
      changed = true;
      await this.audit.record({ actorId: companyId, action: 'update', entity: 'company', entityId: companyId, companyId, summary: `Resumed ${row.name}: billing settled` });
    }
    if (changed) await this.bus.bust();
  }
}
