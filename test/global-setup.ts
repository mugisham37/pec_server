import { execFileSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readdirSync, readFileSync, statSync } from 'node:fs';
import { join } from 'node:path';
import pg from 'pg';

/** A migrated `pec_test` template (needs `pnpm db:up`), rebuilt only when ./drizzle changes. */
export default async function setup() {
  const hash = createHash('sha256');
  for (const f of readdirSync('drizzle', { recursive: true, encoding: 'utf8' }).sort()) {
    const path = join('drizzle', f);
    if (statSync(path).isFile()) hash.update(f).update(readFileSync(path));
  }
  const stamp = hash.digest('hex');
  const admin = new pg.Client({ connectionString: 'postgres://pec:pec@localhost:5436/pec' });
  await admin.connect();
  const { rows } = await admin.query("select shobj_description(oid, 'pg_database') as stamp from pg_database where datname = 'pec_test'");
  if (rows[0]?.stamp !== stamp) {
    await admin.query('drop database if exists pec_test with (force)');
    await admin.query('create database pec_test');
    execFileSync('npx', ['drizzle-kit', 'migrate'], { env: { ...process.env, DATABASE_URL: 'postgres://pec:pec@localhost:5436/pec_test' }, stdio: 'pipe' });
    // Stamped last, so a failed migration is redone next run.
    await admin.query(`comment on database pec_test is '${stamp}'`);
  }
  // Dropped together here: the first drop pays one checkpoint and the rest are cheap, instead of one checkpoint per file.
  const stale = await admin.query<{ datname: string }>(String.raw`select datname from pg_database where datname like 'pec\_test\_%'`);
  for (const { datname } of stale.rows) await admin.query(`drop database "${datname}" with (force)`);
  await admin.end();
}
