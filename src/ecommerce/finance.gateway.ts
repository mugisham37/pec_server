import { Injectable, Logger } from '@nestjs/common';
import { and, eq, inArray, isNull } from 'drizzle-orm';
import { accountFor } from '../finance/finance.shared.js';
import type { Tx } from '../database/database.module.js';
import { accounts, bills as billsTable, invoices } from '../database/schema/finance.js';
import type { PaymentMethod } from '../domain/common.js';
import { BillsService } from '../finance/bills/bills.service.js';
import { InvoicesService } from '../finance/invoices/invoices.service.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { addDays } from '../domain/dates.js';
import { invoiceSplit, ORDER_INVOICE_DAYS } from './ecommerce.rules.js';
import { DEPT } from './access.js';

/** The account each method's money lands in when it exists; otherwise the method's kind of account. */
const ACCOUNT_SLUG: Record<PaymentMethod, string> = { momo: 'mtn-momo', airtel: 'airtel-money', bank: 'bk-main', cash: 'equity-operations', card: 'equity-operations' };

export type Cash = {
  method: PaymentMethod;
  accountId?: string;
  amount: bigint;
  memo: string;
  source: { type: string; id: string; ref?: string };
  counterparty: string;
  reference?: string;
};

/** Every write e-commerce makes into Finance. */
@Injectable()
export class FinanceGateway {
  constructor(
    private readonly ledger: LedgerService,
    private readonly invoices: InvoicesService,
    private readonly bills: BillsService,
    private readonly clock: Clock,
  ) {}

  private async accountId(tx: Tx, method: PaymentMethod, chosen?: string): Promise<string> {
    if (chosen) return chosen;
    const [account] = await tx.select({ id: accounts.id }).from(accounts).where(and(eq(accounts.slug, ACCOUNT_SLUG[method]), isNull(accounts.deletedAt)));
    return account?.id ?? accountFor(tx, method);
  }

  /** The account a method's money lands in. */
  accountFor(tx: Tx, method: PaymentMethod) {
    return this.accountId(tx, method);
  }

  cashAccount(tx: Tx) {
    return this.accountId(tx, 'cash');
  }

  private async move(tx: Tx, c: Cash, direction: 'in' | 'out', ledgerCode: string) {
    const { transactionId } = await this.ledger.moveMoney(tx, {
      accountId: await this.accountId(tx, c.method, c.accountId),
      amount: c.amount,
      direction,
      ledgerCode,
      date: this.clock.today(),
      memo: c.memo,
      source: c.source,
      departmentId: DEPT,
      ...(ledgerCode === LEDGER.receivable && { category: LEDGER.sales }),
      counterparty: c.counterparty,
      reference: c.reference,
      method: c.method,
    });
    return transactionId;
  }

  /** Moves the VAT inside a VAT-inclusive cash sale (or refund) between the income account and VAT payable. */
  private async vat(tx: Tx, c: Cash, direction: 'sale' | 'refund') {
    const { vat } = invoiceSplit(c.amount);
    if (!vat) return;
    const side = { departmentId: DEPT };
    const [dr, cr] = direction === 'sale' ? [LEDGER.sales, LEDGER.vat] : [LEDGER.vat, LEDGER.salesReturns];
    await this.ledger.post(tx, {
      date: this.clock.today(),
      memo: `VAT on ${c.memo}`,
      source: c.source,
      lines: [
        { ...side, account: dr, debit: vat },
        { ...side, account: cr, credit: vat },
      ],
    });
  }

  /** Cash sale with no invoice: income + output VAT. */
  async sale(tx: Tx, c: Cash): Promise<string> {
    const id = await this.move(tx, c, 'in', LEDGER.sales);
    await this.vat(tx, c, 'sale');
    return id;
  }

  async refund(tx: Tx, c: Cash): Promise<string> {
    const id = await this.move(tx, c, 'out', LEDGER.salesReturns);
    await this.vat(tx, c, 'refund');
    return id;
  }

  private async journal(tx: Tx, memo: string, source: Cash['source'], lines: [string, string, bigint][]) {
    const side = { departmentId: DEPT };
    for (const [dr, cr, amount] of lines)
      if (amount) await this.ledger.post(tx, { date: this.clock.today(), memo, source, lines: [{ ...side, account: dr, debit: amount }, { ...side, account: cr, credit: amount }] });
  }

  /** Sale paid with points or a card: the liability becomes income, with its VAT. */
  storedSale(tx: Tx, amount: bigint, memo: string, source: Cash['source']) {
    return this.journal(tx, memo, source, [[LEDGER.storedValue, LEDGER.sales, amount], [LEDGER.sales, LEDGER.vat, invoiceSplit(amount).vat]]);
  }

  /** A refund or return given as store credit (or points/card value put back). */
  storedRefund(tx: Tx, amount: bigint, memo: string, source: Cash['source']) {
    return this.journal(tx, memo, source, [[LEDGER.salesReturns, LEDGER.storedValue, amount], [LEDGER.vat, LEDGER.salesReturns, invoiceSplit(amount).vat]]);
  }

  /** Unused store credit handed back as money. */
  async payStored(tx: Tx, c: Cash) {
    return this.move(tx, c, 'out', LEDGER.storedValue);
  }

  /** Goods sent back to the supplier: less owed, less stock, and the input VAT claimed on them is reversed. */
  supplierCredit(tx: Tx, c: { net: bigint; vat: bigint; memo: string; source: Cash['source'] }) {
    return this.journal(tx, c.memo, c.source, [[LEDGER.payable, LEDGER.inventory, c.net], [LEDGER.payable, LEDGER.vatInput, c.vat]]);
  }

  /** Draft invoice totalling exactly the order total. `issueInvoice` books it after the order commits. */
  async invoiceOrder(tx: Tx, order: { id: string; ref: string }, customer: { name: string; tin?: string; email?: string; phone?: string; address?: string }, total: bigint) {
    const today = this.clock.today();
    const { net, rounding } = invoiceSplit(total);
    const invoice = await this.invoices.createDraft(tx, {
      customer: { ...customer, link: { type: 'order', id: order.id } },
      departmentId: DEPT,
      issueDate: today,
      dueDate: addDays(today, ORDER_INVOICE_DAYS),
      lines: [
        { description: `Shop order ${order.ref}`, quantity: 1, unitPrice: net, vat: 'standard' },
        ...(rounding ? [{ description: 'Rounding', quantity: 1, unitPrice: rounding, vat: 'zero' as const }] : []),
      ],
    });
    return { id: invoice.id, ref: invoice.ref };
  }

  /** EBM number + AR posting. Calls RRA, so never inside a transaction; a failure leaves a draft Finance can issue. */
  async issueInvoice(ref: string) {
    try {
      await this.invoices.issue(ref, []);
    } catch (error) {
      new Logger('Shop').warn(`Invoice ${ref} left in draft: ${error instanceof Error ? error.message : error}`);
    }
  }

  /** Money received against an order invoice: clears AR and marks the invoice paid. */
  async payInvoice(tx: Tx, invoiceId: string, c: Cash): Promise<string> {
    const [open] = await tx.select({ status: invoices.status }).from(invoices).where(eq(invoices.id, invoiceId)).for('update');
    if (open?.status !== 'issued') throw new AppError('conflict', 'The invoice for this order is not open. Check Finance.');
    const transactionId = await this.move(tx, c, 'in', LEDGER.receivable);
    await tx.update(invoices).set({ status: 'paid', paidAt: this.clock.today(), transactionId }).where(eq(invoices.id, invoiceId));
    return transactionId;
  }

  /** An unpaid order invoice is voided with its order, leaving no receivable behind. */
  async voidInvoice(tx: Tx, invoiceId: string, reason: string) {
    const [inv] = await tx.select({ ref: invoices.ref, status: invoices.status }).from(invoices).where(eq(invoices.id, invoiceId));
    if (inv?.status === 'issued') await this.invoices.void(inv.ref, reason);
    else if (inv?.status === 'draft') await tx.update(invoices).set({ status: 'void', voidReason: reason }).where(eq(invoices.id, invoiceId));
  }

  /** Supplier bill for goods received, approved (the PO was): posts inventory + input VAT / payable (COGS posts on sale). */
  async supplierBill(
    tx: Tx,
    b: { supplier: { id: string; name: string; paymentTermsDays: number }; supplierRef: string; purchaseOrder: { id: string; ref: string }; net: bigint; vat: bigint },
  ) {
    const today = this.clock.today();
    const draft = await this.bills.createDraft(tx, {
      supplierName: b.supplier.name,
      supplierId: b.supplier.id,
      supplierRef: b.supplierRef,
      departmentId: DEPT,
      ledgerCode: LEDGER.inventory,
      description: `Stock received on ${b.purchaseOrder.ref}`,
      net: b.net,
      vat: b.vat,
      withholding: 0n,
      billDate: today,
      dueDate: addDays(today, b.supplier.paymentTermsDays),
      sourceType: 'purchase-order',
      sourceId: b.purchaseOrder.id,
    });
    await tx.update(billsTable).set({ status: 'approved' }).where(eq(billsTable.id, draft.id));
    const side = { departmentId: DEPT, partyId: b.supplier.id };
    await this.ledger.post(tx, {
      date: today,
      memo: `Bill ${draft.ref} – ${b.supplier.name}`,
      source: { type: 'bill', id: draft.id, ref: draft.ref },
      lines: [
        { ...side, account: LEDGER.inventory, debit: b.net },
        { ...side, account: LEDGER.vatInput, debit: b.vat },
        { ...side, account: LEDGER.payable, credit: b.net + b.vat },
      ],
    });
    return { id: draft.id, ref: draft.ref, net: b.net, vat: b.vat, total: b.net + b.vat };
  }

  billsFor(tx: Tx, purchaseOrderIds: string[]) {
    return tx.select().from(billsTable).where(and(eq(billsTable.sourceType, 'purchase-order'), inArray(billsTable.sourceId, purchaseOrderIds)));
  }

  billsOfSupplier(tx: Tx, supplierId: string) {
    return tx.select().from(billsTable).where(eq(billsTable.supplierId, supplierId)).orderBy(billsTable.billDate);
  }
}
