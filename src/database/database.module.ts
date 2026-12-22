import { Module } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { DrizzleModule } from '@nestjs/drizzle';
import { drizzle, type NodePgDatabase } from 'drizzle-orm/node-postgres';
import type { Env } from '../config/env.js';

export type Database = NodePgDatabase;

/** One pooled Postgres client for the whole app; inject with `@InjectDrizzle() db: Database`. Closed on shutdown. */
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
})
export class DatabaseModule {}
