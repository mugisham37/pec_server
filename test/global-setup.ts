import { execFileSync } from 'node:child_process';
import { Redis } from 'ioredis';
import pg from 'pg';

/** A fresh, migrated `pec_test` for every run (needs `pnpm db:up`). */
export default async function setup() {
  const admin = new pg.Client({ connectionString: 'postgres://pec:pec@localhost:5436/pec' });
  await admin.connect();
  await admin.query('drop database if exists pec_test with (force)');
  await admin.query('create database pec_test');
  await admin.end();
  execFileSync('npx', ['drizzle-kit', 'migrate'], { env: { ...process.env, DATABASE_URL: 'postgres://pec:pec@localhost:5436/pec_test' }, stdio: 'pipe' });
  const redis = new Redis('redis://localhost:6382/5');
  await redis.flushdb();
  await redis.quit();
}
