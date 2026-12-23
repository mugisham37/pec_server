/** The per-company scheduled work. Every method runs inside the company's `CompanyContext`. */
import { Injectable, Logger } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { CommsService } from '../comms/comms.service.js';
import { and, count, eq, gte, inArray, isNotNull, isNull, ne } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import { reportStates, userPreferences, users } from '../database/schema/identity.js';
import { notifications, taxReturns } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { addDays } from '../domain/dates.js';
import type { RoleSlug } from '../domain/people.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { Clock } from '../shared/clock.js';
import { NotifyService, type NotifyInput } from '../shared/notify/notify.service.js';
import { reportDue, TZ } from './schedules.js';

const TAX_NOTICE_DAYS = [7, 3, 1, 0];

@Injectable()
export class CompanyJobs {
  private readonly logger = new Logger('Jobs');

  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly notify: NotifyService,
    private readonly audit: AuditService,
    private readonly comms: CommsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private async notifyRoles(roles: RoleSlug[], input: Omit<NotifyInput, 'userIds'>) {
    await this.tx.withTx(async (tx) => {
      const people = await tx.select({ id: users.id }).from(users).where(and(eq(users.status, 'active'), inArray(users.role, roles)));
      await this.notify.notify(tx, { ...input, userIds: people.map((p) => p.id) });
    });
  }

  async taxDeadlines() {
    const today = this.clock.today();
    const due = await this.tx.withTx((tx) =>
      tx
        .select()
        .from(taxReturns)
        .where(and(ne(taxReturns.status, 'paid'), inArray(taxReturns.dueDate, TAX_NOTICE_DAYS.map((d) => addDays(today, d))))),
    );
    for (const r of due) {
      await this.notifyRoles(['finance-manager', 'accountant'], {
        type: 'deadline',
        module: 'compliance',
        title: `${r.type.toUpperCase()} ${r.period} is due ${r.dueDate === today ? 'today' : `on ${r.dueDate}`}`,
        body: `${r.ref} is ${r.status}.`,
        href: `/taxes/${r.ref}`,
      });
    }
  }

  async verifyAudit(companyId: string) {
    const result = await this.audit.verify(companyId);
    if (result.ok) return;
    this.logger.error(`AUDIT CHAIN BROKEN for company ${companyId} at seq ${result.brokenAt} (event ${result.eventId})`);
    await this.notifyRoles(['ceo', 'system-admin'], {
      type: 'system',
      event: 'security',
      module: 'admin',
      title: 'Audit log check failed',
      body: `The audit chain is broken at entry ${result.brokenAt}.`,
      href: '/audit-log',
    });
  }

  /** shortcut: tells the owner the report is due; rendering and mailing the file is not built. */
  async reportSchedules() {
    const today = this.clock.today();
    const hour = Number(new Intl.DateTimeFormat('en-GB', { hour: '2-digit', hourCycle: 'h23', timeZone: TZ }).format(this.clock.now()));
    await this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(reportStates).where(isNotNull(reportStates.schedule));
      for (const row of rows) {
        const schedule = row.schedule as Parameters<typeof reportDue>[0] & { format: string };
        if (!reportDue(schedule, today, hour)) continue;
        await this.notify.notify(tx, {
          userIds: [row.userId],
          type: 'reminder',
          module: 'finance',
          title: `Scheduled report: ${row.report}`,
          body: `Your ${schedule.frequency} ${schedule.format.toUpperCase()} report is due. Open it to export.`,
          href: `/reports/${row.report}`,
        });
      }
    });
  }

  /** Unread notifications since the last digest: daily by default, weekly on Mondays. */
  async digests() {
    const monday = new Date(`${this.clock.today()}T00:00:00Z`).getUTCDay() === 1;
    const rows = await this.tx.withTx(async (tx) => {
      const prefs = new Map((await tx.select().from(userPreferences)).map((p) => [p.userId, p.digest]));
      const out: { userId: string; email: string; unread: number }[] = [];
      for (const user of await tx.select({ id: users.id, email: users.email }).from(users).where(eq(users.status, 'active'))) {
        const frequency = prefs.get(user.id) ?? 'daily';
        if (frequency === 'off' || (frequency === 'weekly' && !monday)) continue;
        const since = new Date(this.clock.now().getTime() - (frequency === 'weekly' ? 7 : 1) * 86_400_000);
        const [row] = await tx
          .select({ unread: count() })
          .from(notifications)
          .where(and(eq(notifications.userId, user.id), isNull(notifications.readAt), gte(notifications.createdAt, since)));
        if (row!.unread) out.push({ userId: user.id, email: user.email, unread: row!.unread });
      }
      return out;
    });
    const link = new URL('/notifications', this.config.get('APP_ORIGIN', { infer: true }));
    await this.tx.withTx(async () => {
      for (const r of rows) {
        await this.comms.send('generic', { userId: r.userId, email: r.email }, {}, undefined, { channels: ['email'], subject: `${r.unread} unread in PEC`, text: `You have ${r.unread} unread notifications.\n\n${link}` });
      }
    });
  }
}
