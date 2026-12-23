// Release step: applies ./drizzle with the runtime ORM, so the image needs no drizzle-kit.
import { drizzle } from 'drizzle-orm/node-postgres';
import { migrate } from 'drizzle-orm/node-postgres/migrator';

if (!process.env.DATABASE_URL) throw new Error('DATABASE_URL is required.');
const db = drizzle(process.env.DATABASE_URL);
try {
  await migrate(db, { migrationsFolder: './drizzle' });
  console.log('Migrations applied.');
} finally {
  await db.$client.end();
}
