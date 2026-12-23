import { boolean, date, integer, jsonb, snakeCase, text, unique, uuid } from 'drizzle-orm/pg-core';
import { Contract, ContractCategory, TaxObligation, TaxReturn, TaxType } from '../../domain/compliance.js';
import { enumOf, base, departmentEnum, indexes, money, ts } from './common.js';
import { bills, transactions } from './finance.js';
import { users } from './identity.js';
import { properties } from './real-estate.js';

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
  { ...base(), period: text().notNull(), /** Null for a casual worker without a sign-in; then `staffId` is set. */ userId: uuid().references(() => users.id), staffId: uuid(), departmentId: departmentEnum().notNull(), basic: money().notNull(), allowances: money().notNull().default(0n), rssbNumber: text(), /** Frozen when the run is posted. */ net: money(), paidAt: date() },
  (t) => [...indexes(t), unique().on(t.companyId, t.period, t.userId), unique().on(t.companyId, t.period, t.staffId)],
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

export const payrollRunStatus = enumOf('payroll_run_status', ['pending-approval', 'approved', 'rejected', 'posted']);

export const payrollRuns = compliance.table(
  'payroll_runs',
  { ...base(), period: text().notNull(), status: payrollRunStatus().notNull(), gross: money().notNull(), net: money().notNull(), submittedById: uuid().notNull(), approvedById: uuid(), approvedAt: ts(), note: text() },
  (t) => [...indexes(t), unique().on(t.companyId, t.period)],
);

export const staffCategory = enumOf('staff_category', ['employee', 'casual']);
export const staffStatus = enumOf('staff_status', ['active', 'left']);
export const leaveStatus = enumOf('leave_status', ['requested', 'approved', 'rejected', 'cancelled']);

/** HR tables sit in the compliance schema (with payroll), so tenant row security already covers them. */
export const staffRecords = compliance.table(
  'staff_records',
  {
    ...base(),
    /** Null for casual workers without a sign-in. */
    userId: uuid().references(() => users.id),
    name: text().notNull(),
    category: staffCategory().notNull().default('employee'),
    jobTitle: text().notNull().default(''),
    departmentId: departmentEnum().notNull(),
    startDate: date().notNull(),
    endDate: date(),
    basic: money().notNull().default(0n),
    allowances: money().notNull().default(0n),
    dailyRate: money().notNull().default(0n),
    rssbNumber: text(),
    phoneEnc: text(),
    nationalIdEnc: text(),
    emergencyName: text(),
    emergencyPhoneEnc: text(),
    status: staffStatus().notNull().default('active'),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.userId)],
);

export const leaveTypes = compliance.table(
  'leave_types',
  { ...base(), name: text().notNull(), daysPerYear: integer().notNull(), paid: boolean().notNull().default(true) },
  (t) => [...indexes(t), unique().on(t.companyId, t.name)],
);

export const leaveRequests = compliance.table(
  'leave_requests',
  {
    ...base(),
    staffId: uuid().notNull().references(() => staffRecords.id),
    typeId: uuid().notNull().references(() => leaveTypes.id),
    startDate: date().notNull(),
    endDate: date().notNull(),
    days: integer().notNull(),
    status: leaveStatus().notNull().default('requested'),
    reason: text().notNull().default(''),
    decidedById: uuid(),
    decidedAt: ts(),
    decisionNote: text(),
  },
  (t) => [...indexes(t)],
);

export const attendance = compliance.table(
  'attendance',
  { ...base(), staffId: uuid().notNull().references(() => staffRecords.id), day: date().notNull(), inAt: ts().notNull(), outAt: ts(), source: text().notNull().default('console') },
  (t) => [...indexes(t), unique().on(t.staffId, t.day)],
);

/** District property (immovable) tax register: one row per property and year. */
export const propertyTaxes = compliance.table(
  'property_taxes',
  { ...base(), propertyId: uuid().notNull().references(() => properties.id), year: integer().notNull(), assessedValue: money().notNull(), rateBps: integer().notNull(), amount: money().notNull(), dueDate: date().notNull(), paidAt: date(), reference: text() },
  (t) => [...indexes(t), unique().on(t.propertyId, t.year)],
);
