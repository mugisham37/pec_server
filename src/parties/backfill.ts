/**
 * `pnpm db:backfill-parties`: creates/links a party for every existing tenant, landlord, customer, supplier and
 * ticket buyer that has none. Safe to run again.
 */
import type { Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { NestFactory } from '@nestjs/core';
import { getDrizzleToken } from '@nestjs/drizzle';
import { and, asc, eq, gt, isNull } from 'drizzle-orm';
import { AppModule } from '../app.module.js';
import type { Env } from '../config/env.js';
import type { Database, Tx } from '../database/database.module.js';
import { companies, customers, landlords, suppliers, tenants, ticketSales } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { decrypt } from '../shared/auth/secrets.js';
import { createLogger } from '../shared/request-context.js';
import { CompanyContext } from '../shared/tenancy.js';
import { linkParty, type LinkInput } from './link.js';

type Table = typeof tenants | typeof landlords | typeof customers | typeof suppliers | typeof ticketSales;

async function backfill<T extends Table>(txs: TxService, key: string, table: T, input: (row: T['$inferSelect']) => LinkInput) {
  let last: string | undefined;
  let linked = 0;
  for (;;) {
    const rows = await txs.withTx(async (tx: Tx) => {
      const batch = (await tx
        .select()
        .from(table as typeof tenants)
        .where(and(isNull(table.partyId), last ? gt(table.id, last) : undefined))
        .orderBy(asc(table.id))
        .limit(200)) as T['$inferSelect'][];
      for (const row of batch) {
        const partyId = await linkParty(tx, key, input(row), { onlyIfReachable: table === ticketSales });
        if (!partyId) continue;
        await tx.update(table as typeof tenants).set({ partyId }).where(eq(table.id, row.id));
        linked++;
      }
      return batch;
    });
    if (rows.length < 200) return linked;
    last = rows.at(-1)!.id;
  }
}

export async function backfillParties(txs: TxService, key: string) {
  const open = (v: string | null) => (v ? decrypt(key, v) : null);
  const contact = (v: unknown) => (v ?? {}) as { phone?: string; email?: string };
  return {
    tenants: await backfill(txs, key, tenants, (r) => ({ role: 'tenant', name: r.name, kind: r.kind, phone: open(r.phoneEnc), email: r.email, tin: r.tin, nationalId: open(r.idNumberEnc) })),
    landlords: await backfill(txs, key, landlords, (r) => ({ role: 'landlord', name: r.name, ...contact(r.contact), tin: r.tin })),
    customers: await backfill(txs, key, customers, (r) => ({ role: r.tin ? 'business-customer' : 'customer', name: r.name, kind: r.tin ? 'company' : 'person', phone: open(r.phoneEnc), email: r.email, tin: r.tin })),
    suppliers: await backfill(txs, key, suppliers, (r) => ({ role: 'supplier', name: r.name, kind: 'company', ...contact(r.contact), tin: r.tin })),
    buyers: await backfill(txs, key, ticketSales, (r) => ({ role: 'buyer', name: r.buyerName, phone: r.buyerPhone, email: r.buyerEmail })),
  };
}

if (process.argv[1] === import.meta.filename) {
  const app = await NestFactory.createApplicationContext(AppModule, { logger: createLogger(), abortOnError: false });
  try {
    const db = app.get<Database>(getDrizzleToken(), { strict: false });
    const txs = app.get(TxService as Type<TxService>, { strict: false });
    const key = app.get<ConfigService<Env, true>>(ConfigService).get('PII_KEY', { infer: true });
    for (const { id, slug } of await db.select({ id: companies.id, slug: companies.slug }).from(companies)) {
      console.log(slug, await CompanyContext.run({ companyId: id }, () => backfillParties(txs, key)));
    }
  } finally {
    await app.close();
  }
}
