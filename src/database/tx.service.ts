import { AsyncLocalStorage } from 'node:async_hooks';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { sql } from 'drizzle-orm';
import { CompanyContext } from '../shared/tenancy.js';
import type { Database, Tx } from './database.module.js';

const current = new AsyncLocalStorage<Tx>();

/**
 * Every tenant query goes through here: the transaction runs as the `pec_app` role with
 * `app.company_id` set, so Row-Level Security applies. Nested calls join the outer transaction.
 * Without a CompanyContext it throws: cross-company (platform, sign-in) code uses the raw client.
 */
@Injectable()
export class TxService {
  constructor(@InjectDrizzle() private readonly db: Database) {}

  withTx<T>(fn: (tx: Tx) => Promise<T>): Promise<T> {
    const open = current.getStore();
    if (open) return fn(open);
    const { companyId } = CompanyContext.require();
    return this.db.transaction(async (tx) => {
      await setCompany(tx, companyId);
      return current.run(tx, () => fn(tx));
    });
  }
}

/** `SET LOCAL` equivalents that accept parameters; both end with the transaction. */
export async function setCompany(tx: Tx, companyId: string) {
  await tx.execute(sql`select set_config('app.company_id', ${companyId}, true), set_config('role', 'pec_app', true)`);
}
