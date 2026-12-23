import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Tx } from '../../database/database.module.js';
import { bills, budgetLines, budgets, ledgerAccounts } from '../../database/schema/finance.js';
import { users } from '../../database/schema/identity.js';
import { requisitionItems, requisitions } from '../../database/schema/operations.js';
import { TxService } from '../../database/tx.service.js';
import type { DepartmentId } from '../../domain/common.js';
import { daysBetween } from '../../domain/dates.js';
import { check } from '../../domain/permissions.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { assertCan, toPermissionUser, type SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { NotifyService } from '../../shared/notify/notify.service.js';
import { CompanyContext } from '../../shared/tenancy.js';
import type { budgetChangeSchema, budgetSchema } from '../finance.schemas.js';
import { checkVersion, deptScope, fmt, found } from '../finance.shared.js';
import { ledgerSums } from '../reports/ledger-sums.js';
import { total } from '../reports/statements.js';

/** Used = (spent + committed) / budget; <80% on track, 80–99% warning, ≥100% over. */
export const budgetStatus = (used: number) => (used >= 1 ? 'over' : used >= 0.8 ? 'warning' : 'on-track');
const share = (part: bigint, whole: bigint) => (whole ? Number(part) / Number(whole) : 0);

@Injectable()
export class BudgetsService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
    private readonly clock: Clock,
  ) {}

  /** Approved requisitions and bills waiting for approval (approved bills are already spent in the ledger). */
  private async commitments(tx: Tx, fy: number) {
    const approved = await tx.select().from(requisitions).where(eq(requisitions.status, 'approved'));
    const items = approved.length ? await tx.select().from(requisitionItems).where(inArray(requisitionItems.requisitionId, approved.map((r) => r.id))) : [];
    const waiting = await tx.select().from(bills).where(and(eq(bills.status, 'pending-approval')));
    return [
      ...approved
        .filter((r) => (r.submittedAt ?? r.createdAt).getUTCFullYear() === fy)
        .map((r) => ({
          departmentId: r.departmentId,
          ledgerCode: r.category,
          ref: r.ref,
          title: r.title,
          amount: r.approvedAmount ?? total(items.filter((i) => i.requisitionId === r.id).map((i) => BigInt(i.qty) * i.unitPrice)),
          href: `/requisitions/${r.ref}`,
        })),
      ...waiting
        .filter((b) => b.billDate.startsWith(String(fy)))
        .map((b) => ({ departmentId: b.departmentId, ledgerCode: b.ledgerCode, ref: b.ref, title: `${b.supplierName} – ${b.description}`, amount: b.net, href: `/finance/bills?bill=${b.ref}` })),
    ];
  }

  private async build(tx: Tx, fy: number) {
    const all = await tx.select().from(budgets);
    const year = all.filter((b) => b.fiscalYear === fy);
    const lines = year.length ? await tx.select().from(budgetLines).where(inArray(budgetLines.budgetId, year.map((b) => b.id))) : [];
    const names = new Map((await tx.select().from(ledgerAccounts)).map((l) => [l.code, l.name]));
    const actuals = await ledgerSums(tx, { from: `${fy}-01-01`, to: `${fy}-12-31` });
    const commits = await this.commitments(tx, fy);
    const rows = year.map((b) => {
      const own = commits.filter((c) => c.departmentId === b.departmentId);
      const detail = lines
        .filter((l) => l.budgetId === b.id)
        .map((l) => {
          const spent = total(actuals.filter((a) => a.departmentId === b.departmentId && a.code === l.ledgerCode).map((a) => a.net));
          const committed = total(own.filter((c) => c.ledgerCode === l.ledgerCode).map((c) => c.amount));
          const used = share(spent + committed, l.amount);
          return { ledgerCode: l.ledgerCode, name: names.get(l.ledgerCode) ?? l.ledgerCode, budget: l.amount, spent, committed, left: l.amount - spent - committed, used, status: budgetStatus(used) };
        });
      const budget = total(detail.map((l) => l.budget));
      const spent = total(detail.map((l) => l.spent));
      const committed = total(detail.map((l) => l.committed));
      const used = share(spent + committed, budget);
      return { departmentId: b.departmentId, approval: b.status, version: b.version, budget, spent, committed, remaining: budget - spent - committed, used, status: budgetStatus(used), lines: detail, commits: own };
    });
    return { rows, years: [...new Set(all.map((b) => b.fiscalYear))].sort() };
  }

  overview(user: SessionUser, fy: number) {
    const scope = deptScope(user);
    const today = this.clock.today();
    return this.tx.withTx(async (tx) => {
      const built = await this.build(tx, fy);
      const rows = built.rows.filter((r) => !scope || r.departmentId === scope);
      const sum = (k: 'budget' | 'spent' | 'committed' | 'remaining') => total(rows.map((r) => r[k]));
      const elapsed = Math.min(1, Math.max(0, (daysBetween(`${fy}-01-01`, today) + 1) / (daysBetween(`${fy}-01-01`, `${fy}-12-31`) + 1)));
      return { fy, rows, total: { budget: sum('budget'), spent: sum('spent'), committed: sum('committed'), remaining: sum('remaining') }, elapsed, years: built.years };
    });
  }

  /** Creates or replaces a department's annual budget. */
  save(user: SessionUser, fiscalYear: number, departmentId: DepartmentId, input: z.output<typeof budgetSchema>, ifMatch?: number) {
    assertCan(user, 'budgets', 'edit', { department: departmentId });
    const { companyId, userId } = CompanyContext.require();
    const codes = input.lines.map((l) => l.ledgerCode);
    if (new Set(codes).size !== codes.length) throw new AppError('invalid', 'Each category can appear once.');
    return this.tx.withTx(async (tx) => {
      const [before] = await tx.select().from(budgets).where(and(eq(budgets.fiscalYear, fiscalYear), eq(budgets.departmentId, departmentId))).for('update');
      if (before) checkVersion(before.version, ifMatch);
      const [budget] = await tx
        .insert(budgets)
        .values({ companyId, createdBy: userId, fiscalYear, departmentId, status: input.status })
        .onConflictDoUpdate({ target: [budgets.companyId, budgets.fiscalYear, budgets.departmentId], set: { status: input.status, version: sql`${budgets.version} + 1`, updatedAt: new Date() } })
        .returning();
      await tx.delete(budgetLines).where(eq(budgetLines.budgetId, budget.id));
      if (input.lines.length) await tx.insert(budgetLines).values(input.lines.map((l) => ({ ...l, companyId, budgetId: budget.id })));
      await this.audit.record({ action: 'update', entity: 'budget', entityId: budget.id, entityRef: `FY${fiscalYear}`, summary: `Saved the FY${fiscalYear} ${departmentId} budget` });
      return { ...budget, lines: input.lines };
    });
  }

  /** Finance and the CEO change budgets directly; department managers send a request to the finance manager. */
  change(user: SessionUser, c: z.output<typeof budgetChangeSchema>) {
    assertCan(user, 'budgets', 'view', { department: c.departmentId });
    if (c.type === 'move' && (!c.fromCode || c.fromCode === c.toCode)) throw new AppError('invalid', 'Pick two different lines.');
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(budgets).where(and(eq(budgets.fiscalYear, c.fiscalYear), eq(budgets.departmentId, c.departmentId))).for('update');
      const budget = found(row, 'Budget');
      const usage = (await this.build(tx, c.fiscalYear)).rows.find((r) => r.departmentId === c.departmentId);
      const source = c.type === 'move' ? c.fromCode : c.type === 'decrease' ? c.toCode : undefined;
      if (source) {
        const line = usage?.lines.find((l) => l.ledgerCode === source);
        const left = line && line.left > 0n ? line.left : 0n;
        if (c.amount > left) throw new AppError('invalid', `Can't take more than the ${fmt(left)} left on ${line?.name ?? source}.`);
      }
      const ref = `FY${c.fiscalYear}`;
      const direct = check(toPermissionUser(user), 'budgets', 'edit', { asOf: this.clock.today(), grants: user.permissions, department: c.departmentId }).ok;
      if (!direct) {
        const managers = await tx.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.role, 'finance-manager'), eq(users.status, 'active')));
        await this.notify.notify(tx, {
          userIds: managers.map((m) => m.id),
          type: 'approval',
          module: 'finance',
          title: `Budget change requested: ${c.type} ${fmt(c.amount)} RWF`,
          body: c.reason,
          href: `/finance/budgets/${c.fiscalYear}?expand=${c.departmentId}`,
        });
        await this.audit.record({ action: 'create', entity: 'budget', entityId: budget.id, entityRef: ref, summary: `Requested a budget ${c.type} of ${fmt(c.amount)} RWF: ${c.reason}` });
        return { applied: false, approver: managers[0]?.name ?? 'Finance' };
      }
      const current = await tx.select().from(budgetLines).where(eq(budgetLines.budgetId, budget.id));
      const add = async (ledgerCode: string, delta: bigint) => {
        const amount = (current.find((l) => l.ledgerCode === ledgerCode)?.amount ?? 0n) + delta;
        if (amount < 0n) throw new AppError('invalid', 'A budget line cannot go below 0.');
        await tx
          .insert(budgetLines)
          .values({ companyId, budgetId: budget.id, ledgerCode, amount })
          .onConflictDoUpdate({ target: [budgetLines.budgetId, budgetLines.ledgerCode], set: { amount, updatedAt: new Date() } });
      };
      if (c.type === 'move') await add(c.fromCode!, -c.amount);
      await add(c.toCode, c.type === 'decrease' ? -c.amount : c.amount);
      await tx.update(budgets).set({ version: budget.version + 1 }).where(eq(budgets.id, budget.id));
      await this.audit.record({ action: 'update', entity: 'budget', entityId: budget.id, entityRef: ref, summary: `Budget ${c.type} of ${fmt(c.amount)} RWF (${c.departmentId}): ${c.reason}` });
      return { applied: true };
    });
  }
}
