import { Global, Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DrizzleModule } from '@nestjs/drizzle';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Env } from '../config/env.js';
import '../shared/money.js'; // bigint JSON serialisation for every row that leaves the app
import { TxService } from './tx.service.js';

export type Database = NodePgDatabase;
export type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/**
 * One pooled Postgres client for the whole app; closed on shutdown.
 * Inject `TxService` for company data; `@InjectDrizzle() db: Database` only for cross-company code.
 */
@Global()
@Module({
  imports: [
    DrizzleModule.forRootAsync({
      inject: [ConfigService],
      useFactory: (config: ConfigService<Env, true>) => ({
        db: drizzle({
          connection: {
            connectionString: config.get('DATABASE_URL', { infer: true }),
            max: config.get('DATABASE_POOL_MAX', { infer: true }),
            idleTimeoutMillis: 30_000,
            connectionTimeoutMillis: 5_000,
          },
        }),
      }),
    }),
  ],
  providers: [TxService],
  exports: [TxService],
})
export class DatabaseModule {}
