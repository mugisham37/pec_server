import { Injectable, type OnModuleInit } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { payrollLines, staffRecords } from '../database/schema/compliance.js';
import { users } from '../database/schema/identity.js';
import { customers, orders, returns } from '../database/schema/ecommerce.js';
import { ticketSales } from '../database/schema/events.js';
import { requisitions } from '../database/schema/operations.js';
import { paymentIntents } from '../database/schema/payments.js';
import { landlords, leases, payouts, rentInvoices, tenants } from '../database/schema/real-estate.js';
import { allow } from '../ecommerce/access.js';
import { totalOf } from '../ecommerce/ecommerce.rules.js';
import { OrdersRepository } from '../ecommerce/orders.repository.js';
import { OrdersService } from '../ecommerce/orders.service.js';
import { BoxOfficeService } from '../events/box-office.service.js';
import { assertEvents } from '../events/context.js';
import { splitVat } from '../events/events.rules.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { RequisitionsRepository } from '../operations/requisitions.repository.js';
import { requisitionTotal } from '../operations/rules.js';
import { RequisitionsService } from '../operations/requisitions.service.js';
import { BookRepository } from '../real-estate/book.repository.js';
import { assertRe } from '../real-estate/common.js';
import { LandlordMoneyService } from '../real-estate/landlord-money.service.js';
import { LeasesService } from '../real-estate/leases.service.js';
import * as v from '../real-estate/views.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { TxService } from '../database/tx.service.js';
import '../ecommerce/ecommerce.events.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { CompanyContext } from '../shared/tenancy.js';
import { PaymentsService } from './payments.service.js';
import { PaymentPurposeRegistry, type Booking, type Described, type Intent, type Subject, type Wanted } from './purpose.js';

function one<T>(rows: T[], what: string): T {
  if (!rows[0]) throw new AppError('not-found', `${what} not found.`);
  return rows[0];
}
const id = (subject: Subject) => {
  if (!subject.id) throw new AppError('invalid', 'Say which record this payment is for.');
  return subject.id;
};
const exact = (wanted: Wanted, amount: bigint) => {
  if (wanted.amount !== undefined && wanted.amount !== amount) throw new AppError('invalid', `Amount must equal ${amount.toLocaleString('en-US')} RWF.`);
  return amount;
};

/** One handler per purpose; each one only translates an intent into a call on the existing business service. */
@Injectable()
export class PurposeHandlers implements OnModuleInit {
  constructor(
    private readonly registry: PaymentPurposeRegistry,
    private readonly clock: Clock,
    private readonly ledger: LedgerService,
    private readonly books: BookRepository,
    private readonly leasesService: LeasesService,
    private readonly landlordMoney: LandlordMoneyService,
    private readonly orderRepo: OrdersRepository,
    private readonly ordersService: OrdersService,
    private readonly boxOffice: BoxOfficeService,
    private readonly requisitionsService: RequisitionsService,
    private readonly requisitionsRepo: RequisitionsRepository,
    private readonly events: DomainEventHandlers,
    private readonly payments: PaymentsService,
    private readonly notify: NotifyService,
    private readonly tx: TxService,
  ) {}

  onModuleInit() {
    // Money the shop owes back to a buyer (returns, cancelled orders) goes out as a payout intent, so late failures are seen.
    this.events.on('shop.payout', 'shop-payout', (p) => this.shopPayout(p));

    this.registry.register({
      purposes: ['rent-invoice', 'deposit'],
      authorize: (user) => assertRe(user, 'create'),
      describe: (tx, subject, wanted) => this.describeRent(tx, subject, wanted),
      apply: async (tx, intent, actor, b) => {
        const lease = await this.lease(tx, { type: intent.subjectType, id: intent.subjectId });
        return this.leasesService.pay(actor, lease.ref, { amount: intent.amount, method: b.method, accountId: b.accountId, reference: b.reference, payerPhone: intent.metadata.phone });
      },
    });

    this.registry.register({
      purposes: ['shop-order'],
      authorize: (user) => allow(user),
      describe: async (tx, subject, wanted) => {
        const order = one(await tx.select().from(orders).where(eq(orders.id, id(subject))), 'Order');
        if (order.status === 'draft' || order.status === 'cancelled') throw new AppError('conflict', `A ${order.status} order can't take a payment.`);
        if (order.paymentStatus !== 'unpaid') throw new AppError('conflict', 'This order is already paid.');
        const [customer] = order.customerId ? await tx.select().from(customers).where(eq(customers.id, order.customerId)) : [];
        const amount = exact(wanted, totalOf(await this.orderRepo.plainLines(tx, order)));
        return { amount, direction: 'in', partyId: customer?.partyId, name: customer?.name, label: `Order ${order.ref}` };
      },
      apply: async (tx, intent, actor, b) => {
        const order = one(await tx.select({ ref: orders.ref }).from(orders).where(eq(orders.id, intent.subjectId!)), 'Order');
        return this.ordersService.collectPayment(actor, order.ref, { method: b.method, accountId: b.accountId, amount: intent.amount, reference: b.reference, payerPhone: intent.metadata.phone });
      },
    });

    this.registry.register({
      purposes: ['ticket-order'],
      authorize: (user) => assertEvents(user, 'edit'),
      describe: async (tx, subject, wanted) => {
        const sale = one(await tx.select().from(ticketSales).where(eq(ticketSales.id, id(subject))), 'Ticket order');
        if (sale.status !== 'pending') throw new AppError('conflict', "This order isn't waiting for payment.");
        return { amount: exact(wanted, sale.total), direction: 'in', partyId: sale.partyId, phone: sale.buyerPhone ?? undefined, name: sale.buyerName, label: `Tickets ${sale.ref}` };
      },
      apply: (_tx, intent, actor, b) => this.boxOffice.markPaid(actor, intent.subjectId!, b.reference, b.accountId, b.method),
    });

    this.registry.register({
      purposes: ['payout'],
      authorize: (user) => assertCan(user, 'transactions', 'create'),
      describe: (tx, subject, wanted, user) =>
        subject.type === 'return' || subject.type === 'order-refund'
          ? this.describeShopRefund(tx, subject, wanted)
          : subject.type === 'requisition' ? this.describeRequisition(tx, subject, wanted, user) : subject.type === 'payroll-line' ? this.describeSalary(tx, subject, wanted) : this.describePayout(tx, subject, wanted),
      apply: async (tx, intent, actor, b) => {
        // The return or cancellation already booked the money out.
        if (intent.subjectType === 'return' || intent.subjectType === 'order-refund') return;
        if (intent.subjectType === 'payroll-line') return this.bookSalary(tx, intent, b);
        if (intent.subjectType === 'payout') return this.landlordMoney.payPayout(intent.subjectId!, b.accountId);
        const r = one(await tx.select({ ref: requisitions.ref }).from(requisitions).where(eq(requisitions.id, intent.subjectId!)), 'Request');
        const method = b.method === 'airtel' ? 'momo' : b.method === 'card' ? 'bank' : b.method;
        return this.requisitionsService.pay(actor, r.ref, { accountId: b.accountId, method, date: this.clock.today(), reference: b.reference });
      },
      failed: async (tx, intent) => {
        if ((intent.subjectType !== 'return' && intent.subjectType !== 'order-refund') || !intent.createdBy) return;
        await this.notify.notify(tx, {
          userIds: [intent.createdBy],
          type: 'system',
          module: 'ecommerce',
          title: `${intent.metadata.label} failed`,
          body: `The ${intent.method} payout of ${intent.amount} RWF was refused. Try it again, or pay by bank or cash.`,
          href: '/ecommerce/returns',
        });
      },
    });

    this.registry.register({
      purposes: ['refund'],
      authorize: (user) => assertCan(user, 'transactions', 'approve'),
      describe: async (tx, subject, wanted) => {
        const original = one(await tx.select().from(paymentIntents).where(eq(paymentIntents.id, id(subject))), 'Payment');
        return {
          amount: wanted.amount ?? original.amount,
          direction: 'out',
          partyId: original.partyId,
          phone: original.metadata.phone,
          name: original.metadata.name,
          label: `Refund of ${original.metadata.label ?? 'a payment'}`,
        };
      },
      apply: (tx, intent, _actor, b) => this.bookRefund(tx, intent, b),
    });
  }

  private async describeShopRefund(tx: Tx, subject: Subject, wanted: Wanted): Promise<Described> {
    const phone = wanted.phone;
    if (subject.type === 'return') {
      const r = one(await tx.select().from(returns).where(eq(returns.id, id(subject))), 'Return');
      return { amount: exact(wanted, r.refundAmount), direction: 'out', phone, label: `Refund ${r.ref}` };
    }
    const order = one(await tx.select({ ref: orders.ref }).from(orders).where(eq(orders.id, id(subject))), 'Order');
    if (wanted.amount === undefined) throw new AppError('invalid', 'Say how much to pay back.');
    return { amount: wanted.amount, direction: 'out', phone, label: `Refund of order ${order.ref}` };
  }

  private async shopPayout(p: { provider: 'momo' | 'airtel'; phone: string; amount: string; reference: string; notifyUserId: string }) {
    const subject = await this.tx.withTx(async (tx) => {
      const [r] = await tx.select({ id: returns.id }).from(returns).where(eq(returns.ref, p.reference));
      if (r) return { type: 'return', id: r.id };
      const [o] = await tx.select({ id: orders.id }).from(orders).where(eq(orders.ref, p.reference.replace(/-refund$/, '')));
      return o && { type: 'order-refund', id: o.id };
    });
    if (!subject) return;
    const { companyId } = CompanyContext.require();
    // Authorised when the refund was approved; the worker only sends it.
    const actor = { userId: p.notifyUserId, companyId, role: 'ceo', departmentId: null, permissions: {}, approvalLimit: 0, accessEndsAt: null, mfa: true } as unknown as SessionUser;
    await CompanyContext.run({ companyId, userId: p.notifyUserId }, () =>
      this.tx.withTx(async () => {
        try {
          const intent = await this.payments.createIntent(actor, { purpose: 'payout', subject, method: p.provider, phone: p.phone, amount: BigInt(p.amount) });
          await this.payments.start(intent.id);
        } catch (e) {
          // Delivered twice: the first delivery made the payment.
          if (!(e instanceof AppError && e.message === 'A payment for this already exists.')) throw e;
        }
      }),
    );
  }

  private async lease(tx: Tx, subject: Subject) {
    if (subject.type === 'rent-invoice') {
      const invoice = one(await tx.select({ leaseId: rentInvoices.leaseId }).from(rentInvoices).where(eq(rentInvoices.id, id(subject))), 'Rent invoice');
      return one(await tx.select().from(leases).where(eq(leases.id, invoice.leaseId)), 'Lease');
    }
    return one(await tx.select().from(leases).where(eq(leases.id, id(subject))), 'Lease');
  }

  private async describeRent(tx: Tx, subject: Subject, wanted: Wanted): Promise<Described> {
    const lease = await this.lease(tx, subject);
    const book = await this.books.load(tx, { leaseIds: [lease.id] });
    const owed = v.sumOf(v.leaseOpenItems(book, lease.id, this.clock.today()), (i) => i.balance);
    if (!owed) throw new AppError('conflict', 'Nothing is due on this lease right now.');
    const amount = wanted.amount ?? owed;
    if (amount > owed) throw new AppError('invalid', `Amount can't be more than the ${owed.toLocaleString('en-US')} RWF owed.`);
    const [tenant] = await tx.select({ name: tenants.name, partyId: tenants.partyId }).from(tenants).where(eq(tenants.id, lease.tenantId));
    return { amount, direction: 'in', partyId: tenant?.partyId, name: tenant?.name, label: `Rent ${lease.ref}` };
  }

  private async describeSalary(tx: Tx, subject: Subject, wanted: Wanted): Promise<Described> {
    const l = one(await tx.select().from(payrollLines).where(eq(payrollLines.id, id(subject))), 'Payslip');
    if (!l.net) throw new AppError('conflict', 'Post the payroll run first.');
    if (l.paidAt) throw new AppError('conflict', 'This salary was already paid.');
    const [person] = l.userId
      ? await tx.select({ name: users.name }).from(users).where(eq(users.id, l.userId))
      : await tx.select({ name: staffRecords.name }).from(staffRecords).where(eq(staffRecords.id, l.staffId!));
    return { amount: exact(wanted, l.net), direction: 'out', phone: wanted.phone, name: person?.name, label: `Salary ${l.period} · ${person?.name ?? ''}` };
  }

  /** Clears net salaries payable (2700). */
  private async bookSalary(tx: Tx, intent: Intent, b: Booking) {
    await this.ledger.moveMoney(tx, {
      accountId: b.accountId,
      amount: intent.amount,
      direction: 'out',
      ledgerCode: LEDGER.salariesPayable,
      date: this.clock.today(),
      memo: intent.metadata.label ?? 'Salary',
      source: { type: 'payment-intent', id: intent.id },
      counterparty: intent.metadata.name,
      reference: b.reference,
      method: b.method,
    });
    await tx.update(payrollLines).set({ paidAt: this.clock.today() }).where(eq(payrollLines.id, intent.subjectId!));
  }

  private async describePayout(tx: Tx, subject: Subject, wanted: Wanted): Promise<Described> {
    const p = one(await tx.select().from(payouts).where(eq(payouts.id, id(subject))), 'Payout');
    if (p.status !== 'approved') throw new AppError('conflict', p.status === 'paid' ? 'This payout was already paid.' : 'This payout is still waiting for approval.');
    const wallet = wanted.method === 'momo' || wanted.method === 'airtel';
    if (wallet && p.method !== 'momo') throw new AppError('invalid', 'This payout was approved as a bank transfer.');
    const landlord = one(await tx.select().from(landlords).where(eq(landlords.id, p.landlordId)), 'Landlord');
    const onFile = (landlord.contact as { phone?: string }).phone;
    // A typed number never overrides the one on file; a saved method of the landlord does.
    return { amount: exact(wanted, p.net), direction: 'out', partyId: landlord.partyId, phone: wanted.savedPhone ? wanted.phone : (onFile ?? wanted.phone), name: landlord.name, label: `Payout ${p.ref}` };
  }

  private async describeRequisition(tx: Tx, subject: Subject, wanted: Wanted, user: SessionUser): Promise<Described> {
    assertCan(user, 'transactions', 'edit');
    const r = await this.requisitionsRepo.get(tx, { id: id(subject) });
    if (r.status !== 'approved') throw new AppError('conflict', `${r.ref} must be approved before it's paid.`);
    if (r.requesterId === user.userId) throw new AppError('forbidden', "You can't pay your own request.");
    const amount = r.approvedAmount ?? requisitionTotal(r.items);
    return { amount: exact(wanted, amount), direction: 'out', phone: wanted.phone, name: r.payee.name, label: r.ref };
  }

  /**
   * Money handed back through the provider. Unclaimed money leaves suspense; claimed money reverses its income.
   * shortcut: no VAT or ticket/stock reversal here; use the module's own refund or return flow for that.
   */
  private async bookRefund(tx: Tx, intent: Intent, b: Booking) {
    const original = one(await tx.select().from(paymentIntents).where(eq(paymentIntents.id, intent.subjectId!)), 'Payment');
    const code = !original.appliedAt ? LEDGER.suspense : original.purpose === 'rent-invoice' ? LEDGER.rent : original.subjectType === 'contribution' ? LEDGER.reserveFund : original.purpose === 'deposit' ? LEDGER.deposits : original.purpose === 'invoice' ? LEDGER.otherIncome : LEDGER.salesReturns;
    await this.ledger.moveMoney(tx, {
      accountId: b.accountId,
      amount: intent.amount,
      direction: 'out',
      ledgerCode: code,
      date: this.clock.today(),
      memo: intent.metadata.label ?? 'Refund',
      source: { type: 'payment-intent', id: intent.id },
      counterparty: intent.metadata.name,
      reference: b.reference,
      method: b.method,
    });
    // Ticket prices include VAT: handing the money back takes the VAT back too.
    const vat = original.appliedAt && original.purpose === 'ticket-order' ? splitVat(intent.amount).vat : 0n;
    if (vat)
      await this.ledger.post(tx, {
        date: this.clock.today(),
        memo: `VAT · ${intent.metadata.label ?? 'Refund'}`,
        source: { type: 'payment-intent', id: intent.id },
        lines: [{ account: LEDGER.vat, debit: vat }, { account: LEDGER.salesReturns, credit: vat }],
      });
  }
}
