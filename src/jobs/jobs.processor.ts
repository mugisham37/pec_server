import { InjectQueue, Processor, WorkerHost } from '@nestjs/bullmq';
import { Logger, type OnApplicationBootstrap } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { OutboxDeadLetters } from '@nestjs/outbox';
import type { Job, Queue } from 'bullmq';
import { eq, lt } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import { companies, platformSessions, sessions } from '../database/schema/index.js';
import { KpiService } from '../analytics/kpi.service.js';
import { CheckoutService } from '../checkout/checkout.service.js';
import { CompanyBillingService } from '../platform/billing.service.js';
import { RentalsService } from '../real-estate/rentals/rentals.service.js';
import { LateFeesService } from '../real-estate/late-fees.service.js';
import { ApprovalsService } from '../shared/approvals/approvals.service.js';
import { Clock } from '../shared/clock.js';
import { CompanyContext } from '../shared/tenancy.js';
import { CompanyJobs } from './company-jobs.service.js';
import { SCHEDULES, TZ, type JobName } from './schedules.js';

export const JOBS_QUEUE = 'scheduled-jobs';
const DAY = 86_400_000;

/**
 * BullMQ job schedulers fire once per tick however many workers run. Receipt chasers and contract
 * notices are not here: they are delayed outbox events. Idempotency keys are purged hourly by the
 * events processor.
 */
@Processor(JOBS_QUEUE)
export class JobsProcessor extends WorkerHost implements OnApplicationBootstrap {
  private readonly logger = new Logger('Jobs');

  constructor(
    @InjectQueue(JOBS_QUEUE) private readonly queue: Queue,
    @InjectDrizzle() private readonly db: Database,
    private readonly clock: Clock,
    private readonly jobs: CompanyJobs,
    private readonly lateFees: LateFeesService,
    private readonly rentals: RentalsService,
    private readonly billing: CompanyBillingService,
    private readonly checkout: CheckoutService,
    private readonly kpis: KpiService,
    private readonly approvals: ApprovalsService,
    private readonly deadLetters: OutboxDeadLetters,
  ) {
    super();
  }

  async onApplicationBootstrap() {
    for (const [name, pattern] of Object.entries(SCHEDULES)) {
      await this.queue.upsertJobScheduler(name, { pattern, tz: TZ }, { name, opts: { removeOnComplete: { count: 100 }, removeOnFail: { count: 500 } } });
    }
  }

  async process(job: Job) {
    const name = job.name as JobName;
    if (name === 'cleanup') return this.cleanup();
    // Cross-company by nature.
    if (name === 'billing') return this.billing.run();
    const run: Record<Exclude<JobName, 'cleanup' | 'billing'>, (companyId: string) => Promise<unknown>> = {
      'checkout-expiry': () => this.checkout.expire(),
      'late-fees': () => this.lateFees.run(),
      rentals: () => this.rentals.daily(),
      'kpi-snapshots': () => this.kpis.snapshot(),
      'approval-escalation': () => this.approvals.escalateOverdue(),
      'approval-reminders': () => this.approvals.remindDue(),
      'tax-deadlines': () => this.jobs.taxDeadlines(),
      'report-schedules': () => this.jobs.reportSchedules(),
      'daily-digests': () => this.jobs.digests(),
      'audit-verify': (id) => this.jobs.verifyAudit(id),
    };
    const failed: string[] = [];
    for (const { id } of await this.db.select({ id: companies.id }).from(companies).where(eq(companies.status, 'active'))) {
      try {
        await CompanyContext.run({ companyId: id }, () => run[name](id));
      } catch (error) {
        // One company's failure must not starve the others; not retried, so nobody is notified twice.
        this.logger.error(`${name} failed for company ${id}`, error instanceof Error ? error.stack : String(error));
        failed.push(id);
      }
    }
    if (failed.length) throw new Error(`${name} failed for ${failed.length} companies`);
  }

  /** Cross-company, so the raw client. Sessions stay 30 days past expiry for the security page. */
  private async cleanup() {
    const now = this.clock.now().getTime();
    await this.db.delete(sessions).where(lt(sessions.expiresAt, new Date(now - 30 * DAY)));
    await this.db.delete(platformSessions).where(lt(platformSessions.expiresAt, new Date(now)));
    await this.deadLetters.purge({ failedBefore: now - 30 * DAY });
  }
}
