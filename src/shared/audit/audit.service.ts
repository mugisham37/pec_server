import { Injectable } from '@nestjs/common';
import { and, asc, desc, eq, gt, sql } from 'drizzle-orm';
import { TxService } from '../../database/tx.service.js';
import { auditEvents } from '../../database/schema/index.js';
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

  /** Appends to the company's chain, inside the caller's transaction when there is one. */
  record(input: AuditInput) {
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      // One writer per company chain until commit; also covers the empty chain, which has no row to lock.
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`audit:${companyId}`}, 0))`);
      const [head] = await tx
        .select({ seq: auditEvents.seq, hash: auditEvents.hash })
        .from(auditEvents)
        .where(eq(auditEvents.companyId, companyId))
        .orderBy(desc(auditEvents.seq))
        .limit(1);
      const entity = { type: input.entity, id: input.entityId };
      const module = input.module ?? auditModule({ entity });
      const prevHash = head?.hash ?? GENESIS_HASH;
      const row = {
        id: uuidv7(),
        companyId,
        seq: head ? head.seq + 1 : 0,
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
      await tx.insert(auditEvents).values({ ...row, createdBy: row.actorId, prevHash, hash: hashAudit(row, prevHash) });
      return { id: row.id, seq: row.seq };
    });
  }

  /** Recomputes the whole chain of one company. */
  verify(companyId: string): Promise<ChainResult> {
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
