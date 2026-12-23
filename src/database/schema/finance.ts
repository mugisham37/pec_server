import { sql } from 'drizzle-orm';
import { check, date, index, integer, jsonb, numeric, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { Account, Bill, Budget, Invoice, InvoiceLine, LedgerAccount, MonthClose, Reconciliation, Transaction } from '../../domain/finance.js';
import { enumOf, base, departmentEnum, indexes, money, openOnly, paymentMethodEnum, ts } from './common.js';
import { users } from './identity.js';

export const finance = snakeCase.schema('finance');
export const accountKind = enumOf('account_kind', Account.shape.kind.options);
export const ledgerType = enumOf('ledger_type', LedgerAccount.shape.type.options);
export const txDirection = enumOf('tx_direction', Transaction.shape.direction.options);
export const txStatus = enumOf('tx_status', Transaction.shape.status.options);
export const invoiceStatus = enumOf('invoice_status', Invoice.shape.status.options);
export const vatCode = enumOf('vat_code', InvoiceLine.shape.vat.options);
export const billStatus = enumOf('bill_status', Bill.shape.status.options);
export const captureSource = enumOf('capture_source', Bill.shape.capturedFrom.unwrap().options);
export const budgetStatus = enumOf('budget_status', Budget.shape.status.options);
export const reconciliationStatus = enumOf('reconciliation_status', Reconciliation.shape.status.options);
export const monthCloseStatus = enumOf('month_close_status', MonthClose.shape.status.options);

export const ledgerAccounts = finance.table(
  'ledger_accounts',
  { ...base(), code: text().notNull(), name: text().notNull(), type: ledgerType().notNull() },
  (t) => [...indexes(t), unique().on(t.companyId, t.code)],
);

/** Bank, MoMo and cash accounts. */
export const accounts = finance.table(
  'accounts',
  {
    ...base(),
    slug: text().notNull(),
    name: text().notNull(),
    kind: accountKind().notNull(),
    institution: text().notNull(),
    numberMasked: text().notNull(),
    openingBalance: money().notNull().default(0n),
    openingDate: date().notNull(),
    custodianId: uuid().references(() => users.id),
    ledgerAccountId: uuid().references(() => ledgerAccounts.id),
    /** Removed during setup; restorable. */
    deletedAt: ts(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug)],
);

/** Lock with `SELECT ... FOR UPDATE` in the same transaction as the journal. */
export const accountBalances = finance.table(
  'account_balances',
  { ...base(), accountId: uuid().notNull().references(() => accounts.id), balance: money().notNull().default(0n) },
  (t) => [...indexes(t), unique().on(t.accountId)],
);

export const journalEntries = finance.table(
  'journal_entries',
  {
    ...base(),
    ref: text().notNull(),
    date: date().notNull(),
    memo: text().notNull().default(''),
    sourceType: text(),
    sourceId: uuid(),
    reversesId: uuid(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), unique().on(t.reversesId), index().on(t.companyId, t.date)],
);

export const journalLines = finance.table(
  'journal_lines',
  {
    ...base(),
    entryId: uuid().notNull().references(() => journalEntries.id),
    ledgerAccountId: uuid().notNull().references(() => ledgerAccounts.id),
    departmentId: departmentEnum(),
    /** Customer, supplier, tenant...: subledger key. */
    partyId: uuid(),
    debit: money().notNull().default(0n),
    credit: money().notNull().default(0n),
  },
  (t) => [...indexes(t), check('journal_lines_one_side', sql`${t.debit} >= 0 and ${t.credit} >= 0 and (${t.debit} = 0) <> (${t.credit} = 0)`)],
);

export const transactions = finance.table(
  'transactions',
  {
    ...base(),
    ref: text().notNull(),
    date: date().notNull(),
    amount: money().notNull(),
    direction: txDirection().notNull(),
    accountId: uuid().notNull().references(() => accounts.id),
    ledgerCode: text().notNull(),
    departmentId: departmentEnum().notNull(),
    method: paymentMethodEnum().notNull(),
    description: text().notNull(),
    counterparty: text().notNull(),
    reference: text().notNull().default(''),
    status: txStatus().notNull().default('cleared'),
    sourceType: text(),
    sourceId: uuid(),
    transferId: uuid(),
    journalEntryId: uuid().references(() => journalEntries.id),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), index().on(t.companyId, t.date), check('transactions_amount_positive', sql`${t.amount} > 0`)],
);

export const invoices = finance.table(
  'invoices',
  {
    ...base(),
    ref: text().notNull(),
    customer: jsonb().notNull(),
    departmentId: departmentEnum().notNull(),
    issueDate: date().notNull(),
    dueDate: date().notNull(),
    status: invoiceStatus().notNull().default('draft'),
    ebmNumber: text(),
    paidAt: date(),
    transactionId: uuid().references(() => transactions.id),
    sentVia: jsonb(),
    voidReason: text(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), unique().on(t.companyId, t.ebmNumber), index().on(t.companyId, t.dueDate).where(openOnly('issued'))],
);

export const invoiceLines = finance.table(
  'invoice_lines',
  {
    ...base(),
    invoiceId: uuid().notNull().references(() => invoices.id, { onDelete: 'cascade' }),
    description: text().notNull(),
    quantity: numeric({ precision: 14, scale: 3, mode: 'number' }).notNull(),
    unitPrice: money().notNull(),
    vat: vatCode().notNull().default('standard'),
  },
  (t) => indexes(t),
);

export const bills = finance.table(
  'bills',
  {
    ...base(),
    ref: text().notNull(),
    supplierName: text().notNull(),
    supplierId: uuid(),
    supplierRef: text(),
    departmentId: departmentEnum().notNull(),
    ledgerCode: text().notNull(),
    description: text().notNull(),
    budgetCategory: text(),
    net: money().notNull(),
    vat: money().notNull().default(0n),
    withholding: money().notNull().default(0n),
    billDate: date().notNull(),
    dueDate: date().notNull(),
    status: billStatus().notNull().default('draft'),
    sourceType: text(),
    sourceId: uuid(),
    ebmNumber: text(),
    capturedFrom: captureSource(),
    scheduledFor: date(),
    payFromAccountId: uuid().references(() => accounts.id),
    rejectReason: text(),
    paidAt: date(),
    transactionId: uuid().references(() => transactions.id),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), unique().on(t.companyId, t.supplierId, t.supplierRef), index().on(t.companyId, t.dueDate).where(openOnly('approved'))],
);

export const billLines = finance.table(
  'bill_lines',
  { ...base(), billId: uuid().notNull().references(() => bills.id, { onDelete: 'cascade' }), ledgerCode: text().notNull(), description: text().notNull(), net: money().notNull(), vat: money().notNull().default(0n) },
  (t) => indexes(t),
);

export const budgets = finance.table(
  'budgets',
  { ...base(), fiscalYear: integer().notNull(), departmentId: departmentEnum().notNull(), status: budgetStatus().notNull().default('draft') },
  (t) => [...indexes(t), unique().on(t.companyId, t.fiscalYear, t.departmentId)],
);

export const budgetLines = finance.table(
  'budget_lines',
  { ...base(), budgetId: uuid().notNull().references(() => budgets.id, { onDelete: 'cascade' }), ledgerCode: text().notNull(), amount: money().notNull() },
  (t) => [...indexes(t), unique().on(t.budgetId, t.ledgerCode)],
);

export const bankStatementLines = finance.table(
  'bank_statement_lines',
  {
    ...base(),
    accountId: uuid().notNull().references(() => accounts.id),
    date: date().notNull(),
    /** Signed. */
    amount: money().notNull(),
    description: text().notNull(),
    /** Disambiguates identical lines in one statement. */
    seq: integer().notNull().default(0),
    matchedTransactionId: uuid().references(() => transactions.id),
  },
  (t) => [...indexes(t), unique().on(t.accountId, t.date, t.amount, t.description, t.seq)],
);

export const reconciliations = finance.table(
  'reconciliations',
  { ...base(), accountId: uuid().notNull().references(() => accounts.id), period: text().notNull(), statementClosing: money().notNull(), status: reconciliationStatus().notNull().default('in-progress'), reconciledById: uuid().references(() => users.id) },
  (t) => [...indexes(t), unique().on(t.accountId, t.period)],
);

export const monthCloses = finance.table(
  'month_closes',
  {
    ...base(),
    /** "2026-12". A locked period rejects journal writes (trigger). */
    period: text().notNull(),
    status: monthCloseStatus().notNull().default('open'),
    lockedById: uuid().references(() => users.id),
    lockedAt: ts(),
    submittedById: uuid().references(() => users.id),
    reopenReason: text(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.period)],
);

export const closeTasks = finance.table(
  'close_tasks',
  { ...base(), monthCloseId: uuid().notNull().references(() => monthCloses.id, { onDelete: 'cascade' }), key: text().notNull(), label: text().notNull(), doneById: uuid().references(() => users.id), doneAt: ts() },
  (t) => [...indexes(t), unique().on(t.monthCloseId, t.key)],
);
