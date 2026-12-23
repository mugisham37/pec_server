import { Injectable } from '@nestjs/common';
import { and, desc, eq, lt, sql } from 'drizzle-orm';
import type { z } from 'zod';
import { auditEvents, drafts, reportStates } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { toPage } from '../shared/pagination.js';
import type { PageQueryIn, reportExportSchema, scheduleSchema } from './identity.schemas.js';
import { after } from './users.service.js';

type Schedule = z.output<typeof scheduleSchema> & { active: boolean };

/** Per-user drafts and report state. */
@Injectable()
export class UiStateService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly audit: AuditService,
  ) {}

  private draftWhere = (me: SessionUser, kind: string, key: string) => and(eq(drafts.userId, me.userId), eq(drafts.kind, kind), eq(drafts.key, key));
  private draftView = (d: typeof drafts.$inferSelect) => ({ id: d.key, kind: d.kind, savedAt: d.updatedAt, value: d.value });

  async saveDraft(me: SessionUser, kind: string, key: string, value: unknown) {
    const [row] = await this.tx.withTx((tx) =>
      tx
        .insert(drafts)
        .values({ companyId: me.companyId, userId: me.userId, kind, key, value })
        .onConflictDoUpdate({ target: [drafts.userId, drafts.kind, drafts.key], set: { value, updatedAt: this.clock.now() } })
        .returning(),
    );
    return this.draftView(row);
  }

  async getDraft(me: SessionUser, kind: string, key: string) {
    const [row] = await this.tx.withTx((tx) => tx.select().from(drafts).where(this.draftWhere(me, kind, key)));
    if (!row) throw new AppError('not-found', 'No draft.');
    return this.draftView(row);
  }

  async discardDraft(me: SessionUser, kind: string, key: string) {
    await this.tx.withTx((tx) => tx.delete(drafts).where(this.draftWhere(me, kind, key)));
  }

  async listDrafts(me: SessionUser, kind: string, query: PageQueryIn) {
    const before = after(query.cursor);
    const rows = await this.tx.withTx((tx) =>
      tx
        .select()
        .from(drafts)
        .where(and(eq(drafts.userId, me.userId), eq(drafts.kind, kind), before ? lt(drafts.id, before) : undefined))
        .orderBy(desc(drafts.id))
        .limit(query.limit + 1),
    );
    const page = toPage(rows, query.limit, (d) => ({ id: d.id }));
    return { ...page, items: page.items.map(this.draftView) };
  }

  async reportsState(me: SessionUser) {
    const rows = await this.tx.withTx((tx) => tx.select().from(reportStates).where(eq(reportStates.userId, me.userId)));
    return {
      favourites: rows.filter((r) => r.favourite).map((r) => r.report),
      opened: Object.fromEntries(rows.flatMap((r) => (r.state ? [[r.report, (r.state as { openedAt: string }).openedAt]] : []))),
      schedules: rows.flatMap((r) => (r.schedule ? [{ ...(r.schedule as Schedule), id: r.id, slug: r.report }] : [])),
      exports: await this.exports(me),
    };
  }

  /** Files are built by the client; the audit trail is the history of what each person exported. */
  private async exports(me: SessionUser) {
    await this.audit.drain();
    const rows = await this.tx.withTx((tx) =>
      tx
        .select()
        .from(auditEvents)
        .where(and(eq(auditEvents.actorId, me.userId), eq(auditEvents.entityType, 'report'), eq(auditEvents.action, 'export')))
        .orderBy(desc(auditEvents.seq))
        .limit(10),
    );
    return rows.map((r) => {
      const { name, sizeBytes } = r.after as { name: string; sizeBytes: number };
      return { id: r.id, slug: r.entityId, name, sizeBytes, at: r.at };
    });
  }

  async recordExport(report: string, file: z.output<typeof reportExportSchema>) {
    await this.audit.record({ action: 'export', entity: 'report', entityId: report, entityRef: file.name, summary: `Exported ${file.name}`, after: file, module: 'reports' });
  }

  private async upsertReport(me: SessionUser, report: string, insert: Partial<typeof reportStates.$inferInsert>, update: Record<string, unknown>) {
    const [row] = await this.tx.withTx((tx) =>
      tx
        .insert(reportStates)
        .values({ ...insert, companyId: me.companyId, userId: me.userId, report })
        .onConflictDoUpdate({ target: [reportStates.userId, reportStates.report], set: update })
        .returning(),
    );
    return row;
  }

  async toggleFavourite(me: SessionUser, report: string) {
    const row = await this.upsertReport(me, report, { favourite: true }, { favourite: sql`not ${reportStates.favourite}` });
    return { favourite: row.favourite };
  }

  async markOpened(me: SessionUser, report: string) {
    const state = { openedAt: this.clock.now().toISOString() };
    await this.upsertReport(me, report, { state }, { state });
  }

  // shortcut: one schedule per user and report (stored on report_states); own table when more are needed. The worker does not run them yet.
  async saveSchedule(me: SessionUser, input: z.output<typeof scheduleSchema>) {
    const schedule: Schedule = { ...input, active: true };
    const row = await this.upsertReport(me, input.slug, { schedule }, { schedule });
    return { ...schedule, id: row.id };
  }

  async setScheduleActive(me: SessionUser, id: string, active: boolean) {
    const [row] = await this.tx.withTx((tx) =>
      tx
        .update(reportStates)
        .set({ schedule: sql`jsonb_set(${reportStates.schedule}, '{active}', to_jsonb(${active}::boolean))` })
        .where(and(eq(reportStates.id, id), eq(reportStates.userId, me.userId), sql`${reportStates.schedule} is not null`))
        .returning(),
    );
    if (!row) throw new AppError('not-found', 'Schedule not found.');
    return { ...(row.schedule as Schedule), id: row.id };
  }
}
