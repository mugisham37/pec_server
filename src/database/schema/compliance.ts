import { boolean, date, integer, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { Contract, ContractCategory, TaxObligation, TaxReturn, TaxType } from '../../domain/compliance.js';
import { enumOf, base, departmentEnum, indexes, money, ts } from './common.js';
import { bills, transactions } from './finance.js';
import { users } from './identity.js';

export const compliance = snakeCase.schema('compliance');
export const taxType = enumOf('tax_type', TaxType.options);
export const taxFrequency = enumOf('tax_frequency', TaxObligation.shape.frequency.options);
export const taxReturnStatus = enumOf('tax_return_status', TaxReturn.shape.status.options);
export const contractCategory = enumOf('contract_category', ContractCategory.options);
export const contractStatus = enumOf('contract_status', Contract.shape.status.options);

export const taxObligations = compliance.table(
  'tax_obligations',
  { ...base(), type: taxType().notNull(), name: text().notNull(), rateBps: integer(), frequency: taxFrequency().notNull(), dueDay: integer().notNull(), appliesTo: text().notNull() },
  (t) => [...indexes(t), unique().on(t.companyId, t.type)],
);

export const taxReturns = compliance.table(
  'tax_returns',
  { ...base(), ref: text().notNull(), type: taxType().notNull(), period: text().notNull(), dueDate: date().notNull(), status: taxReturnStatus().notNull().default('draft'), filedAmount: money(), filedAt: date(), paidAt: date(), acknowledgement: text(), transactionId: uuid().references(() => transactions.id), readyAt: date(), note: text() },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), unique().on(t.companyId, t.type, t.period)],
);

export const payrollLines = compliance.table(
  'payroll_lines',
  { ...base(), period: text().notNull(), userId: uuid().notNull().references(() => users.id), departmentId: departmentEnum().notNull(), basic: money().notNull(), allowances: money().notNull().default(0n), rssbNumber: text() },
  (t) => [...indexes(t), unique().on(t.companyId, t.period, t.userId)],
);

export const whtCertificates = compliance.table(
  'wht_certificates',
  { ...base(), ref: text().notNull(), billId: uuid().notNull().references(() => bills.id), supplierName: text().notNull(), period: text().notNull(), base: money().notNull(), amount: money().notNull(), issuedAt: date().notNull() },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), unique().on(t.billId)],
);

export const contracts = compliance.table(
  'contracts',
  {
    ...base(),
    ref: text().notNull(),
    title: text().notNull(),
    category: contractCategory().notNull(),
    parties: jsonb().notNull(),
    departmentId: departmentEnum().notNull(),
    ownerId: uuid().notNull().references(() => users.id),
    start: date().notNull(),
    end: date(),
    renewalDate: date(),
    noticeDays: integer().notNull().default(0),
    value: money().notNull().default(0n),
    paymentTerms: text().notNull().default(''),
    status: contractStatus().notNull().default('draft'),
    confidential: boolean().notNull().default(false),
    archivedAt: ts(),
    endingReason: text(),
    endingDecidedAt: date(),
    renewalOfId: uuid(),
    renewedById: uuid(),
    autoRenew: boolean().notNull().default(false),
    scope: text(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const contractVersions = compliance.table(
  'contract_versions',
  { ...base(), contractId: uuid().notNull().references(() => contracts.id, { onDelete: 'cascade' }), contractVersion: integer().notNull(), snapshot: jsonb().notNull(), documentId: uuid(), note: text() },
  (t) => [...indexes(t), unique().on(t.contractId, t.contractVersion)],
);
