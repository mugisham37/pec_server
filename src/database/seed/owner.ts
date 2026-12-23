/**
 * `pnpm db:owner` with OWNER_EMAIL and OWNER_PASSWORD: creates the first platform owner and nothing else.
 * Safe in production (no demo data); does nothing if that email already exists.
 */
import { PasswordHasher } from '@nestjs/authentication';
import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getDrizzleToken } from '@nestjs/drizzle';
import { AppModule } from '../../app.module.js';
import { createLogger } from '../../shared/request-context.js';
import type { Database } from '../database.module.js';
import { platformUsers } from '../schema/index.js';

const email = process.env.OWNER_EMAIL?.trim().toLowerCase();
const password = process.env.OWNER_PASSWORD;
if (!email || !password) throw new Error('Set OWNER_EMAIL and OWNER_PASSWORD.');
if (password.length < 12) throw new Error('OWNER_PASSWORD needs 12 or more characters.');

const app = await NestFactory.createApplicationContext(AppModule, { logger: createLogger(), abortOnError: false });
try {
  const db = app.get<Database>(getDrizzleToken(), { strict: false });
  const hasher = app.get(PasswordHasher as unknown as Type<PasswordHasher>, { strict: false });
  const rows = await db
    .insert(platformUsers)
    .values({ email, name: 'Platform owner', role: 'platform-owner', passwordHash: await hasher.hash(password) })
    .onConflictDoNothing()
    .returning({ id: platformUsers.id });
  console.log(rows.length ? `Created platform owner ${email}.` : `${email} already exists; nothing changed.`);
} finally {
  await app.close();
}
