import { sql } from 'drizzle-orm';
import { boolean, date, integer, jsonb, numeric, snakeCase, text, unique, uniqueIndex, index, uuid } from 'drizzle-orm/pg-core';
import { Approval, ApprovalSubject, Receipt, RequisitionStatus } from '../../domain/operations.js';
import { enumOf, base, departmentEnum, indexes, money, openOnly, roleEnum, ts } from './common.js';
import { users } from './identity.js';

export const operations = snakeCase.schema('operations');
export const requisitionStatus = enumOf('requisition_status', RequisitionStatus.options);
export const receiptStatus = enumOf('receipt_status', Receipt.shape.status.options);
export const receiptSource = enumOf('receipt_source', Receipt.shape.source.unwrap().options);
export const proofKind = enumOf('proof_kind', Receipt.shape.proofKind.unwrap().options);
export const approvalSubject = enumOf('approval_subject', ApprovalSubject.options);
export const approvalDecision = enumOf('approval_decision', Approval.shape.decision.options);
export const payMethod = enumOf('pay_method', ['bank', 'momo', 'cash']);

export const requisitions = operations.table(
  'requisitions',
  {
    ...base(),
    ref: text().notNull(),
    title: text().notNull(),
    purpose: text().notNull(),
    departmentId: departmentEnum().notNull(),
    requesterId: uuid().notNull().references(() => users.id),
    category: text().notNull(),
    payee: jsonb().notNull(),
    linkType: text(),
    linkId: uuid(),
    neededBy: date().notNull(),
    status: requisitionStatus().notNull().default('draft'),
    approvedAmount: money(),
    /** {accountId, method, paidAt, transactionId} */
    payment: jsonb(),
    submittedAt: ts(),
    payMethod: payMethod(),
    attachments: jsonb(),
    route: jsonb(),
    infoRequest: jsonb(),
    cashReturnDeclared: jsonb(),
    /** Money inside this jsonb is stored as digit strings. */
    reconcile: jsonb(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const requisitionItems = operations.table(
  'requisition_items',
  { ...base(), requisitionId: uuid().notNull().references(() => requisitions.id, { onDelete: 'cascade' }), line: integer().notNull(), description: text().notNull(), qty: integer().notNull(), unitPrice: money().notNull() },
  (t) => [...indexes(t), unique().on(t.requisitionId, t.line)],
);

export const receipts = operations.table(
  'receipts',
  {
    ...base(),
    requisitionId: uuid().notNull().references(() => requisitions.id),
    amount: money().notNull(),
    date: date().notNull(),
    vendor: text().notNull(),
    documentId: uuid(),
    status: receiptStatus().notNull().default('submitted'),
    line: integer(),
    ebmNumber: text(),
    text: jsonb(),
    tin: text(),
    vat: money(),
    source: receiptSource(),
    readConfidence: numeric({ precision: 4, scale: 3, mode: 'number' }),
    proofKind: proofKind(),
  },
  // A rejected receipt frees its EBM number for the replacement.
  (t) => [...indexes(t), uniqueIndex('receipts_ebm_live_idx').on(t.companyId, t.ebmNumber).where(sql`status <> 'rejected'`)],
);

export const approvalRules = operations.table(
  'approval_rules',
  {
    ...base(),
    subject: approvalSubject().notNull(),
    order: integer().notNull(),
    name: text().notNull(),
    enabled: boolean().notNull().default(true),
    fallback: boolean().notNull().default(false),
    conditions: jsonb().notNull().default([]),
    steps: roleEnum().array().notNull(),
    reminderHours: integer().notNull(),
    escalateHours: integer().notNull(),
    escalateTo: roleEnum().notNull(),
    requireRejectComment: boolean().notNull().default(true),
    quotesAbove: money(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.subject, t.order)],
);

export const approvalRuleVersions = operations.table(
  'approval_rule_versions',
  { ...base(), subject: approvalSubject().notNull(), ruleVersion: integer().notNull(), publishedAt: ts().notNull(), publishedById: uuid().notNull().references(() => users.id), note: text().notNull(), changes: jsonb().notNull(), rules: jsonb().notNull() },
  (t) => [...indexes(t), unique().on(t.companyId, t.subject, t.ruleVersion)],
);

/** One request for approval of one record; its ladder is in approval_steps. */
export const approvals = operations.table(
  'approvals',
  {
    ...base(),
    subjectType: approvalSubject().notNull(),
    subjectId: uuid().notNull(),
    subjectRef: text().notNull(),
    title: text().notNull(),
    amount: money().notNull(),
    departmentId: departmentEnum().notNull(),
    requesterId: uuid().notNull().references(() => users.id),
    status: approvalDecision().notNull().default('pending'),
    currentStep: integer().notNull().default(1),
  },
  (t) => [...indexes(t), index().on(t.companyId, t.subjectType, t.subjectId), index().on(t.companyId, t.createdAt).where(openOnly('pending'))],
);

export const approvalSteps = operations.table(
  'approval_steps',
  {
    ...base(),
    approvalId: uuid().notNull().references(() => approvals.id, { onDelete: 'cascade' }),
    step: integer().notNull(),
    approverRole: roleEnum().notNull(),
    approverId: uuid().references(() => users.id),
    decision: approvalDecision().notNull().default('pending'),
    comment: text(),
    dueAt: ts().notNull(),
    decidedAt: ts(),
    delegateOfId: uuid().references(() => users.id),
  },
  (t) => [...indexes(t), unique().on(t.approvalId, t.step)],
);
