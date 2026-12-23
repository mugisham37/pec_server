import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { asc, desc, sql } from 'drizzle-orm';
import type { Database } from '../database/database.module.js';
import { platformAuditEvents } from '../database/schema/platform.js';
import { canonicalJson, GENESIS_HASH } from '../domain/audit.js';
import { Clock } from './clock.js';

export type PlatformAuditInput = { actorId: string; action: string; entity: string; entityId: string; companyId?: string | null; summary: string; reason?: string | null; detail?: Record<string, unknown> | null };
type Row = typeof platformAuditEvents.$inferSelect;

export function hashPlatformAudit(row: Omit<Row, 'hash' | 'prevHash'>, prevHash: string) {
  const { seq, at, actorId, action, entity, entityId, companyId, summary, reason, detail } = row;
  const body = { seq, at: at.toISOString(), actorId, action, entity, entityId, companyId: companyId ?? undefined, summary, reason: reason ?? undefined, detail: detail ?? undefined };
  return createHash('sha256').update(prevHash + canonicalJson(JSON.parse(JSON.stringify(body)))).digest('hex');
}

/** What platform users did. Rare writes, so the chain is extended inline under one lock. */
@Injectable()
export class PlatformAuditService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly clock: Clock,
  ) {}

  record(input: PlatformAuditInput) {
    return this.db.transaction(async (tx) => {
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended('platform-audit', 0))`);
      const [head] = await tx.select({ seq: platformAuditEvents.seq, hash: platformAuditEvents.hash }).from(platformAuditEvents).orderBy(desc(platformAuditEvents.seq)).limit(1);
      const prevHash = head?.hash ?? GENESIS_HASH;
      const row = { ...input, seq: head ? head.seq + 1 : 0, at: this.clock.now(), companyId: input.companyId ?? null, reason: input.reason ?? null, detail: input.detail ?? null };
      await tx.insert(platformAuditEvents).values({ ...row, prevHash, hash: hashPlatformAudit(row, prevHash) });
    });
  }

  async verify() {
    const rows = await this.db.select().from(platformAuditEvents).orderBy(asc(platformAuditEvents.seq));
    let hash = GENESIS_HASH;
    for (const [i, row] of rows.entries()) {
      if (row.seq !== i || row.prevHash !== hash || row.hash !== hashPlatformAudit(row, hash)) return { ok: false as const, brokenAt: row.seq };
      hash = row.hash;
    }
    return { ok: true as const, count: rows.length };
  }
}
