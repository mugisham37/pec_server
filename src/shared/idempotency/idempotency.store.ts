import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { IdempotencyStorage, type IdempotencyAcquireResult, type IdempotencyStore, type IdempotencyStoredPayload } from '@nestjs/idempotency';
import { and, eq, isNull, sql } from 'drizzle-orm';
import type { Database } from '../../database/database.module.js';
import { idempotencyRecords as t } from '../../database/schema/index.js';

const after = (ms: number) => sql`now() + ${ms} * interval '1 millisecond'`;
/** A live lock still held by `owner`. */
const held = (key: string, owner: string) => and(eq(t.key, key), eq(t.owner, owner), isNull(t.response), sql`${t.expiresAt} > now()`);

/** Postgres store for `@nestjs/idempotency`; every method is one atomic statement. */
@Injectable()
export class PostgresIdempotencyStore implements IdempotencyStore {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    storage: IdempotencyStorage,
  ) {
    storage.registerSource(this);
  }

  async acquire(key: string, owner: string, fingerprint: string, lockTtl: number): Promise<IdempotencyAcquireResult> {
    const fresh = { owner, fingerprint, response: null, expiresAt: after(lockTtl) };
    const won = await this.db
      .insert(t)
      .values({ key, ...fresh })
      .onConflictDoUpdate({ target: t.key, set: fresh, setWhere: sql`${t.expiresAt} <= now()` })
      .returning({ key: t.key });
    if (won.length) return { state: 'acquired' };
    const [row] = await this.db.select().from(t).where(eq(t.key, key));
    if (!row) return this.acquire(key, owner, fingerprint, lockTtl); // released in between
    return row.response
      ? { state: 'completed', fingerprint: row.fingerprint, response: row.response as IdempotencyStoredPayload }
      : { state: 'in-flight', fingerprint: row.fingerprint };
  }

  async complete(key: string, owner: string, response: IdempotencyStoredPayload, ttl: number) {
    const rows = await this.db.update(t).set({ response, owner: null, expiresAt: after(ttl) }).where(held(key, owner)).returning({ key: t.key });
    return rows.length > 0;
  }

  async release(key: string, owner: string) {
    return (await this.db.delete(t).where(held(key, owner)).returning({ key: t.key })).length > 0;
  }

  async extend(key: string, owner: string, lockTtl: number) {
    return (await this.db.update(t).set({ expiresAt: after(lockTtl) }).where(held(key, owner)).returning({ key: t.key })).length > 0;
  }

  async purge() {
    await this.db.delete(t).where(sql`${t.expiresAt} <= now()`);
  }
}
