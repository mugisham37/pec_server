import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, inArray, type SQL } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { approvalRules, approvalRuleVersions, approvals, approvalSteps, receipts, requisitionItems, requisitions, users } from '../database/schema/index.js';
import type { ApprovalRule } from '../domain/operations.js';
import { AppError } from '../shared/errors.js';
import { kigaliDate } from '../domain/dates.js';
import type { Item, Reconcile } from './rules.js';

export type RequisitionRow = typeof requisitions.$inferSelect;
export type ReceiptRow = typeof receipts.$inferSelect;
export type Payee = { name: string; bank?: string; accountMasked?: string; tin?: string };
export type Payment = { accountId: string; method: string; paidAt: string; reference: string; transactionId: string; entryId: string };
export type InfoRequest = { message: string; byId: string; at: string };
export type Declared = { amount: string; reference: string; at: string };
export type Route = { ruleId: string; ruleName: string; version: number };
export type Attachment = { id: string; name: string; sizeBytes: number };

/** A requisition with its items and typed jsonb columns. */
export type Requisition = Omit<RequisitionRow, 'payee' | 'payment' | 'infoRequest' | 'cashReturnDeclared' | 'reconcile' | 'route' | 'attachments'> & {
  payee: Payee;
  payment: Payment | null;
  infoRequest: InfoRequest | null;
  cashReturnDeclared: Declared | null;
  reconcile: Reconcile | null;
  route: Route | null;
  attachments: Attachment[];
  items: Item[];
};

export const paidDate = (r: Requisition) => (r.payment ? kigaliDate(r.payment.paidAt) : undefined);

export const toRequisition = (row: RequisitionRow, items: Item[]) => ({ ...row, attachments: row.attachments ?? [], items }) as Requisition;

/** The wire shape. */
export function toResponse(r: Requisition) {
  const { companyId: _c, linkType, linkId, departmentId, ...rest } = r;
  return { ...rest, departmentId, link: linkType && linkId ? { type: linkType, id: linkId } : undefined };
}

@Injectable()
export class RequisitionsRepository {
  async items(tx: Tx, ids: string[]): Promise<Map<string, Item[]>> {
    const out = new Map<string, Item[]>(ids.map((id) => [id, []]));
    if (!ids.length) return out;
    const rows = await tx.select().from(requisitionItems).where(inArray(requisitionItems.requisitionId, ids)).orderBy(asc(requisitionItems.line));
    for (const i of rows) out.get(i.requisitionId)!.push({ description: i.description, qty: i.qty, unitPrice: i.unitPrice });
    return out;
  }

  /** By ref or id; `lock` holds the row until the transaction ends. */
  async get(tx: Tx, key: { ref: string } | { id: string }, lock = false): Promise<Requisition> {
    const query = tx.select().from(requisitions).where('ref' in key ? eq(requisitions.ref, key.ref) : eq(requisitions.id, key.id));
    const [row] = await (lock ? query.for('update') : query);
    if (!row) throw new AppError('not-found', 'Requisition not found.');
    return toRequisition(row, (await this.items(tx, [row.id])).get(row.id)!);
  }

  async list(tx: Tx, where: SQL | undefined, limit?: number): Promise<Requisition[]> {
    const query = tx.select().from(requisitions).where(where).orderBy(desc(requisitions.id));
    const rows = await (limit ? query.limit(limit) : query);
    const items = await this.items(tx, rows.map((r) => r.id));
    return rows.map((r) => toRequisition(r, items.get(r.id)!));
  }

  /** Writes the header and bumps the version; `ifMatch` makes a stale edit a 409. */
  async update(tx: Tx, id: string, set: Partial<typeof requisitions.$inferInsert>, version: number, ifMatch?: number) {
    const [row] = await tx
      .update(requisitions)
      .set({ ...set, version: version + 1 })
      .where(and(eq(requisitions.id, id), eq(requisitions.version, ifMatch ?? version)))
      .returning();
    if (!row) throw new AppError('conflict', 'This request changed since you opened it. Reload and try again.');
    return row;
  }

  async replaceItems(tx: Tx, companyId: string, requisitionId: string, items: Item[]) {
    await tx.delete(requisitionItems).where(eq(requisitionItems.requisitionId, requisitionId));
    if (items.length) await tx.insert(requisitionItems).values(items.map((i, line) => ({ ...i, companyId, requisitionId, line })));
  }

  receipts(tx: Tx, requisitionId: string): Promise<ReceiptRow[]> {
    return tx.select().from(receipts).where(eq(receipts.requisitionId, requisitionId)).orderBy(asc(receipts.id));
  }

  /** Ladder of the latest approval round of each requisition. */
  async steps(tx: Tx, ids: string[]) {
    const out = new Map<string, { approvalId: string; status: string; currentStep: number; steps: (typeof approvalSteps.$inferSelect & { approverName: string | null })[] }>();
    if (!ids.length) return out;
    const rows = await tx
      .select({ approval: approvals, step: approvalSteps, approverName: users.name })
      .from(approvals)
      .innerJoin(approvalSteps, eq(approvalSteps.approvalId, approvals.id))
      .leftJoin(users, eq(users.id, approvalSteps.approverId))
      .where(and(eq(approvals.subjectType, 'requisition'), inArray(approvals.subjectId, ids)))
      .orderBy(asc(approvals.id), asc(approvalSteps.step));
    for (const { approval, step, approverName } of rows) {
      let round = out.get(approval.subjectId);
      if (round?.approvalId !== approval.id) {
        round = { approvalId: approval.id, status: approval.status, currentStep: approval.currentStep, steps: [] };
        out.set(approval.subjectId, round);
      }
      round.steps.push({ ...step, approverName });
    }
    return out;
  }

  /** Active people who can be "waited on": managers by department, Finance and CEO company-wide. */
  approvers(tx: Tx) {
    return tx
      .select({ id: users.id, name: users.name, role: users.role, departmentId: users.departmentId })
      .from(users)
      .where(and(eq(users.status, 'active'), inArray(users.role, ['department-manager', 'finance-manager', 'ceo'])))
      .orderBy(asc(users.id));
  }

  async names(tx: Tx, ids: string[]) {
    const rows = ids.length ? await tx.select({ id: users.id, name: users.name }).from(users).where(inArray(users.id, [...new Set(ids)])) : [];
    return new Map(rows.map((u) => [u.id, u.name]));
  }

  async rules(tx: Tx): Promise<ApprovalRule[]> {
    const rows = await tx.select().from(approvalRules).where(eq(approvalRules.subject, 'requisition'));
    return rows.map((r) => ({ ...r, quotesAbove: r.quotesAbove === null ? null : Number(r.quotesAbove) }) as unknown as ApprovalRule);
  }

  async ruleVersion(tx: Tx): Promise<number> {
    const [row] = await tx
      .select({ version: approvalRuleVersions.ruleVersion })
      .from(approvalRuleVersions)
      .where(eq(approvalRuleVersions.subject, 'requisition'))
      .orderBy(desc(approvalRuleVersions.ruleVersion))
      .limit(1);
    return row?.version ?? 0;
  }
}
