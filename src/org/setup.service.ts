import { checkVersion } from '../finance/finance.shared.js';
import { Injectable } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { companyProfile, setupState } from '../database/schema/index.js';
import { needsSetup, nextSetupStep, SETUP_STEPS, setupBlocker, type SetupState, type SetupStepId } from '../domain/settings.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import { approvalPresetRules } from './approval-defaults.js';
import { CompanyService } from './company.service.js';
import type { TaxSetupInput } from './org.schemas.js';

@Injectable()
export class SetupService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly company: CompanyService,
    private readonly approvals: ApprovalsService,
    private readonly clock: Clock,
  ) {}

  /** The company's setup row, created if missing and locked until the transaction ends. */
  private async locked(tx: Tx) {
    const { companyId, userId } = CompanyContext.require();
    await tx.insert(setupState).values({ companyId, createdBy: userId }).onConflictDoNothing();
    const [row] = await tx.select().from(setupState).for('update');
    return { id: row.id, steps: row.steps as SetupState['steps'], completedAt: row.completedAt };
  }

  private view(me: SessionUser, state: { steps: SetupState['steps']; completedAt: Date | null }) {
    const completedAt = state.completedAt?.toISOString();
    return {
      steps: state.steps,
      completedAt: completedAt ?? null,
      next: nextSetupStep({ steps: state.steps }) ?? null,
      needsSetup: needsSetup(me, { setup: { completedAt, steps: state.steps } }),
    };
  }

  get(me: SessionUser) {
    return this.tx.withTx(async (tx) => this.view(me, await this.locked(tx)));
  }

  setStep(me: SessionUser, step: SetupStepId, value: 'todo' | 'done' | 'skipped') {
    return this.tx.withTx(async (tx) => {
      const state = await this.locked(tx);
      const steps = { ...state.steps, [step]: value };
      await tx.update(setupState).set({ steps }).where(eq(setupState.id, state.id));
      await this.audit.record({ action: 'update', module: 'settings.company', entity: 'setup', entityId: state.id, summary: `Setup step ${step}: ${value}` });
      return this.view(me, { ...state, steps });
    });
  }

  complete(me: SessionUser) {
    return this.tx.withTx(async (tx) => {
      const state = await this.locked(tx);
      if (state.completedAt) return this.view(me, state);
      // Untouched steps count as skipped. Check before saving, so a refused finish changes nothing.
      const steps: SetupState['steps'] = Object.fromEntries(SETUP_STEPS.map((s) => [s, state.steps[s] ?? 'skipped']));
      const blocker = setupBlocker({ steps });
      if (blocker) throw new AppError('invalid', blocker);
      const completedAt = this.clock.now();
      await tx.update(setupState).set({ steps, completedAt }).where(eq(setupState.id, state.id));
      await this.audit.record({ action: 'update', module: 'settings.company', entity: 'setup', entityId: state.id, summary: 'Finished first-run setup' });
      return this.view(me, { steps, completedAt });
    });
  }

  /** Development only: shows the wizard again. */
  reset(me: SessionUser) {
    if (process.env.NODE_ENV === 'production') throw new AppError('not-found', 'Not found.');
    return this.tx.withTx(async (tx) => {
      const state = await this.locked(tx);
      await tx.update(setupState).set({ steps: {}, completedAt: null }).where(eq(setupState.id, state.id));
      return this.view(me, { steps: {}, completedAt: null });
    });
  }

  saveTaxes({ vatRegistered, ...taxes }: TaxSetupInput, ifMatch?: number) {
    return this.tx
      .withTx(async (tx) => {
        const [before] = await tx.select().from(companyProfile).for('update');
        if (!before) throw new AppError('not-found', 'Company profile not found.');
        checkVersion(before.version, ifMatch);
        const [row] = await tx
          .update(companyProfile)
          .set({
            vatRegistered,
            vatSince: before.vatSince ?? (vatRegistered ? before.booksStart : null),
            taxes: { ...taxes, rssbNumber: taxes.rssbNumber || undefined },
            version: before.version + 1,
          })
          .where(eq(companyProfile.id, before.id))
          .returning();
        await this.audit.record({
          action: 'update',
          module: 'settings.company',
          risk: before.vatRegistered !== vatRegistered ? 'high' : 'medium',
          entity: 'company',
          entityId: before.id,
          entityRef: before.name,
          summary: 'Set up taxes (VAT, PAYE, WHT, RSSB)',
          before: { vatRegistered: before.vatRegistered, taxes: before.taxes },
          after: { vatRegistered, taxes: row.taxes },
        });
        return row;
      })
      .then((row) => this.company.view(row));
  }

  applyPreset(me: SessionUser, preset: 'simple' | 'managers') {
    if (!['system-admin', 'finance-manager', 'ceo'].includes(me.role)) throw new AppError('forbidden', 'Only admins and the Finance manager can change approval rules.');
    return this.approvals.publishRules('requisition', approvalPresetRules(preset), 'Set up during first-run setup', ['preset']);
  }
}
