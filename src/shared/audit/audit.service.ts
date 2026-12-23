import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, inArray, sql } from 'drizzle-orm';
import { TxService } from '../../database/tx.service.js';
import { auditEvents, auditQueue } from '../../database/schema/index.js';
import { auditModule, auditRisk, canonicalJson, GENESIS_HASH } from '../../domain/audit.js';
import type { AuditAction } from '../../domain/people.js';
import { createHash } from 'node:crypto';
import { Clock } from '../clock.js';
import { uuidv7 } from '../ids.js';
import { CompanyContext } from '../tenancy.js';

export type AuditInput = {
  action: AuditAction;
  /** Entity type, e.g. "requisition". */
  entity: string;
  entityId: string;
  entityRef?: string;
  summary?: string;
  before?: Record<string, unknown>;
  after?: Record<string, unknown>;
  diff?: Record<string, [unknown, unknown]>;
  reason?: string;
  module?: string;
  risk?: 'high' | 'medium' | 'low';
  onBehalfOfId?: string;
  affects?: string[];
  ip?: string;
  device?: string;
  sessionId?: string;
};

type Row = typeof auditEvents.$inferSelect;
export type ChainResult = { ok: true; count: number } | { ok: false; brokenAt: number; eventId: string };

/** JSON round trip so what is hashed is exactly what jsonb gives back (bigint -> string, Date -> ISO). */
const jsonSafe = <T>(v: T): T => (v === undefined ? v : (JSON.parse(JSON.stringify(v)) as T));

const HASHED = [
  'id', 'companyId', 'seq', 'actorId', 'action', 'entityType', 'entityId', 'entityRef', 'summary', 'diff', 'before',
  'after', 'reason', 'at', 'ip', 'module', 'risk', 'device', 'city', 'sessionId', 'onBehalfOfId', 'affects',
] as const;

/** hash = sha256(prevHash + canonical JSON of the stored fields); null and undefined are the same. */
export function hashAudit(row: Partial<Row>, prevHash: string): string {
  const body = Object.fromEntries(HASHED.map((k) => [k, row[k] ?? undefined]));
  return createHash('sha256').update(prevHash + canonicalJson(jsonSafe(body))).digest('hex');
}

export function verifyRows(rows: Row[], from = { seq: 0, hash: GENESIS_HASH }): ChainResult & { hash?: string } {
  let { seq, hash } = from;
  for (const row of rows) {
    if (row.seq !== seq || row.prevHash !== hash || row.hash !== hashAudit(row, hash)) return { ok: false, brokenAt: row.seq, eventId: row.id };
    hash = row.hash;
    seq++;
  }
  return { ok: true, count: seq, hash };
}

function diffOf(before?: Record<string, unknown>, after?: Record<string, unknown>) {
  if (!before || !after) return undefined;
  const keys = [...new Set([...Object.keys(before), ...Object.keys(after)])];
  const changed = keys.filter((k) => canonicalJson(jsonSafe(before[k])) !== canonicalJson(jsonSafe(after[k])));
  return Object.fromEntries(changed.map((k) => [k, [before[k], after[k]]]));
}

@Injectable()
export class AuditService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
  ) {}

  /**
   * Queues an event inside the caller's transaction when there is one (it commits or rolls back with
   * the write). No lock: `drain` chains it afterwards.
   */
  record(input: AuditInput) {
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const entity = { type: input.entity, id: input.entityId };
      const module = input.module ?? auditModule({ entity });
      const event = {
        id: uuidv7(),
        companyId,
        actorId: userId ?? null,
        action: input.action,
        entityType: input.entity,
        entityId: input.entityId,
        entityRef: input.entityRef ?? input.entityId,
        summary: input.summary ?? `${input.action} ${input.entity}`,
        diff: jsonSafe(input.diff ?? diffOf(input.before, input.after)) ?? null,
        before: jsonSafe(input.before) ?? null,
        after: jsonSafe(input.after) ?? null,
        reason: input.reason ?? null,
        at: this.clock.now(),
        ip: input.ip ?? null,
        module,
        risk: input.risk ?? auditRisk({ action: input.action, entity, module }),
        device: input.device ?? null,
        city: null,
        sessionId: input.sessionId ?? null,
        onBehalfOfId: input.onBehalfOfId ?? null,
        affects: input.affects ?? null,
      };
      await tx.insert(auditQueue).values({ companyId, event: jsonSafe(event) });
      return { id: event.id };
    });
  }

  /** Appends every queued event of one company to its chain. Safe to call from anywhere, any number of times. */
  drain(companyId = CompanyContext.require().companyId): Promise<number> {
    return CompanyContext.run({ companyId }, () =>
      this.tx.withTx(async (tx) => {
        const next = () => tx.select().from(auditQueue).where(eq(auditQueue.companyId, companyId)).orderBy(asc(auditQueue.id)).limit(500);
        if (!(await next()).length) return 0;
        // One chainer per company; each statement after the lock sees what the previous holder committed.
        await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`audit:${companyId}`}, 0))`);
        const [head] = await tx
          .select({ seq: auditEvents.seq, hash: auditEvents.hash })
          .from(auditEvents)
          .where(eq(auditEvents.companyId, companyId))
          .orderBy(desc(auditEvents.seq))
          .limit(1);
        let seq = head ? head.seq + 1 : 0;
        let prevHash = head?.hash ?? GENESIS_HASH;
        let done = 0;
        for (;;) {
          const queued = await next();
          if (!queued.length) return done;
          const rows = queued.map(({ event }) => {
            const e = event as Omit<Row, 'seq' | 'at' | 'hash' | 'prevHash'> & { at: string };
            const row = { ...e, seq: seq++, at: new Date(e.at) };
            const hash = hashAudit(row, prevHash);
            const chained = { ...row, createdBy: row.actorId, prevHash, hash };
            prevHash = hash;
            return chained;
          });
          await tx.insert(auditEvents).values(rows);
          await tx.delete(auditQueue).where(inArray(auditQueue.id, queued.map((q) => q.id)));
          done += queued.length;
        }
      }),
    );
  }

  /** Recomputes the whole chain of one company. */
  async verify(companyId: string): Promise<ChainResult> {
    await this.drain(companyId);
    return CompanyContext.run({ companyId }, () =>
      this.tx.withTx(async (tx) => {
        let from = { seq: 0, hash: GENESIS_HASH };
        for (;;) {
          const rows = await tx
            .select()
            .from(auditEvents)
            .where(and(eq(auditEvents.companyId, companyId), gt(auditEvents.seq, from.seq - 1)))
            .orderBy(asc(auditEvents.seq))
            .limit(1000);
          const result = verifyRows(rows, from);
          if (!result.ok) return result;
          if (rows.length < 1000) return { ok: true as const, count: result.count };
          from = { seq: result.count, hash: result.hash! };
        }
      }),
    );
  }
}
