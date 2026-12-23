import { Injectable } from '@nestjs/common';
import { and, getTableColumns, desc, eq, gte, ilike, inArray, isNull, lt, notInArray, or, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Tx } from '../database/database.module.js';
import { auditEvents, users } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { auditScope, MONEY_MODULES, type AuditScope } from '../domain/audit.js';
import { addDays } from '../domain/dates.js';
import { ROLE_LABELS } from '../domain/people.js';
import { check } from '../domain/permissions.js';
import { loadActor, type Actor } from '../shared/approvals/actor.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { keyset } from '../shared/pagination.js';
import { CompanyContext } from '../shared/tenancy.js';
import { AUDIT_EXPORT_MAX, csvCell, maskIp, modulesOfGroup, RETENTION_YEARS, SECURITY_ACTIONS } from './audit-log.rules.js';
import type { auditExportSchema, auditFilter, auditQuery } from './records.schemas.js';

type Filter = z.output<typeof auditFilter>;
type Row = typeof auditEvents.$inferSelect;

/** What the caller may see; applied before anything is counted or exported. */
function scoped(scope: AuditScope, userId: string) {
  if (scope === 'all') return undefined;
  const own = eq(auditEvents.actorId, userId);
  if (scope === 'money') return or(inArray(auditEvents.module, [...MONEY_MODULES]), own);
  return scope === 'own' ? own : sql`false`;
}

function filtered(f: Filter) {
  const like = f.q ? `%${f.q.replace(/[\\%_]/g, '\\$&')}%` : undefined;
  const groups = f.group?.map((g) =>
    g === 'security'
      ? or(inArray(auditEvents.action, [...SECURITY_ACTIONS]), inArray(auditEvents.module, modulesOfGroup('security')))
      : and(inArray(auditEvents.module, modulesOfGroup(g)), notInArray(auditEvents.action, [...SECURITY_ACTIONS])),
  );
  const actors = f.actorId?.filter((a) => a !== 'system') ?? [];
  return and(
    // Days are Kigali days (UTC+2, no DST).
    f.from ? gte(auditEvents.at, new Date(`${f.from}T00:00:00+02:00`)) : undefined,
    f.to ? lt(auditEvents.at, new Date(`${addDays(f.to, 1)}T00:00:00+02:00`)) : undefined,
    groups?.length ? or(...groups) : undefined,
    f.actorId?.length ? or(actors.length ? inArray(auditEvents.actorId, actors) : undefined, f.actorId.includes('system') ? isNull(auditEvents.actorId) : undefined) : undefined,
    f.entityType ? eq(auditEvents.entityType, f.entityType) : undefined,
    f.entityId ? eq(auditEvents.entityId, f.entityId) : undefined,
    f.action?.length ? inArray(auditEvents.action, f.action) : undefined,
    f.risk?.length ? inArray(auditEvents.risk, f.risk) : undefined,
    like ? or(ilike(auditEvents.summary, like), ilike(auditEvents.entityRef, like)) : undefined,
  );
}

@Injectable()
export class AuditLogService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
  ) {}

  async list(me: SessionUser, query: z.output<typeof auditQuery>) {
    await this.audit.drain();
    const k = keyset(query.sort, { at: auditEvents.seq, action: auditEvents.action, entityRef: auditEvents.entityRef, risk: auditEvents.risk }, '-at', auditEvents.id, query.cursor);
    return this.tx.withTx(async (tx) => {
      const { actor, scope } = await this.scope(tx, me);
      const where = and(scoped(scope, me.userId), filtered(query));
      const rows = await tx
        .select({ ...getTableColumns(auditEvents), cursorKey: k.key })
        .from(auditEvents)
        .where(and(where, k.after))
        .orderBy(...k.orderBy)
        .limit(query.limit + 1);
      const page = k.page(rows, query.limit);
      // Totals and filter choices with the first page only; later pages reuse them.
      const first = query.cursor
        ? undefined
        : {
            total: (await tx.select({ total: sql<number>`count(*)`.mapWith(Number) }).from(auditEvents).where(where))[0]!.total,
            actors: await this.people(tx, await tx.selectDistinct({ actorId: auditEvents.actorId }).from(auditEvents).where(scoped(scope, me.userId))),
          };
      return {
        ...page,
        ...first,
        items: page.items.map((r) => view(r, scope)),
        users: await this.people(tx, page.items),
        scope,
        fullIp: scope === 'all',
        canExport: check(actor, 'audit-log', 'export', { asOf: this.clock.today(), grants: actor.grants }).ok || scope !== 'own',
        retentionYears: RETENTION_YEARS,
      };
    });
  }

  async get(me: SessionUser, id: string) {
    await this.audit.drain();
    return this.tx.withTx(async (tx) => {
      const { scope } = await this.scope(tx, me);
      const [row] = await tx.select().from(auditEvents).where(and(eq(auditEvents.id, id), scoped(scope, me.userId)));
      if (!row) throw new AppError('not-found', 'Audit event not found.');
      return view(row, scope);
    });
  }

  /** shortcut: recomputes the chain inside the request; make it a job when a company has millions of events. */
  verify() {
    return this.audit.verify(CompanyContext.require().companyId);
  }

  async export(me: SessionUser, input: z.output<typeof auditExportSchema>) {
    await this.audit.drain();
    return this.tx.withTx(async (tx) => {
      const { scope } = await this.scope(tx, me);
      if (scope === 'own') throw new AppError('forbidden', 'You can only view your own activity.');
      const rows = await tx
        .select()
        .from(auditEvents)
        .where(and(scoped(scope, me.userId), input.ids ? inArray(auditEvents.id, input.ids) : filtered(input.filter)))
        .orderBy(desc(auditEvents.seq))
        .limit(AUDIT_EXPORT_MAX + 1);
      // shortcut: the demo emails large exports; there is no file mail yet, so ask for a narrower filter.
      if (rows.length > AUDIT_EXPORT_MAX) throw new AppError('invalid', `More than ${AUDIT_EXPORT_MAX} events. Narrow the date range.`);
      const people = new Map((await this.people(tx, rows)).map((p) => [p.id, p]));
      await this.audit.record({
        action: 'export',
        entity: 'audit-log',
        entityId: 'audit-log',
        entityRef: 'Audit log',
        summary: `Exported ${rows.length} audit events (${input.label})`,
        module: 'audit-log',
        risk: 'medium',
      });
      const header = ['Seq', 'When', 'Person', 'Role', 'Action', 'Record', 'Summary', 'Module', 'Risk', 'IP', 'Hash'];
      const lines = rows.map((r) => {
        const who = r.actorId ? people.get(r.actorId) : undefined;
        return [r.seq, r.at.toISOString(), who?.name ?? r.actorId ?? 'system', who ? ROLE_LABELS[who.role] : '', r.action, r.entityRef, r.summary, r.module, r.risk, view(r, scope).ip, r.hash];
      });
      return { count: rows.length, csv: [header, ...lines].map((l) => l.map(csvCell).join(',')).join('\r\n') };
    });
  }

  private async scope(tx: Tx, me: SessionUser): Promise<{ actor: Actor; scope: AuditScope }> {
    const actor = await loadActor(tx, me.userId);
    const scope = auditScope(actor, this.clock.today(), actor.grants);
    if (scope === 'none') throw new AppError('forbidden', "You can't see the audit log.");
    return { actor, scope };
  }

  private async people(tx: Tx, rows: Pick<Row, 'actorId'>[]) {
    const ids = [...new Set(rows.flatMap((r) => (r.actorId ? [r.actorId] : [])))];
    return ids.length ? tx.select({ id: users.id, name: users.name, role: users.role }).from(users).where(inArray(users.id, ids)) : [];
  }
}

const view = ({ companyId: _, ip, ...r }: Row, scope: AuditScope) => ({ ...r, ip: scope === 'all' ? ip : maskIp(ip) });
