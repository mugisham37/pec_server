/**
 * `pnpm db:seed [owner-email owner-password]` (or SEED_OWNER_EMAIL / SEED_OWNER_PASSWORD), plus
 * SEED_DEMO_PASSWORD for the demo users. Run after `pnpm build` and `db:migrate`. Never in production.
 */
import { NestFactory } from '@nestjs/core';
import { AppModule } from '../../app.module.js';
import { createLogger } from '../../shared/request-context.js';
import { seed } from './seed.js';

if (process.env.NODE_ENV === 'production') throw new Error('db:seed refuses to run with NODE_ENV=production.');

const [email = process.env.SEED_OWNER_EMAIL, password = process.env.SEED_OWNER_PASSWORD] = process.argv.slice(2);
const demoPassword = process.env.SEED_DEMO_PASSWORD;
if (!email || !password || !demoPassword) throw new Error('Set SEED_OWNER_EMAIL, SEED_OWNER_PASSWORD (or pass them as arguments) and SEED_DEMO_PASSWORD.');
if (password.length < 12 || demoPassword.length < 12) throw new Error('Passwords need 12 or more characters.');

const app = await NestFactory.createApplicationContext(AppModule, { logger: createLogger(), abortOnError: false });
try {
  await seed(app, { email: email.toLowerCase(), password }, demoPassword);
} finally {
  await app.close();
}
