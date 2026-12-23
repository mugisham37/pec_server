import { basename } from 'node:path';
import { Redis } from 'ioredis';
import pg from 'pg';
import { beforeAll } from 'vitest';

// Each e2e file gets its own copy of the migrated `pec_test` (a template), so files never share data.
const name = `pec_test_${basename(expect.getState().testPath ?? 'x').replace(/\W+/g, '_').slice(0, 40)}`;
const url = `postgres://pec:pec@localhost:5436/${name}`;
const admin = new pg.Client({ connectionString: 'postgres://pec:pec@localhost:5436/pec' });
await admin.connect();
await admin.query(`drop database if exists ${name} with (force)`);
await admin.query(`create database ${name} template pec_test`);
await admin.end();
process.env.DATABASE_URL = url;
// Files run in parallel, so each worker also gets its own Redis database (6 and up).
process.env.REDIS_URL = `redis://localhost:6382/${5 + Number(process.env.VITEST_POOL_ID)}`;
beforeAll(async () => {
  const redis = new Redis(process.env.REDIS_URL!);
  await redis.flushdb();
  await redis.quit();
});
