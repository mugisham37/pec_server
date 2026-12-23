/**
 * `pnpm db:company` (or `node dist/database/seed/company.js` in the api container) with
 * COMPANY_NAME, COMPANY_SLUG, COMPANY_TIN, CEO_NAME, CEO_EMAIL, CEO_PASSWORD:
 * creates a company through the normal platform flow (roles, defaults, audit) and gives its CEO a
 * ready password, so they can sign in to the console at once. If the slug exists, its CEO login
 * becomes CEO_EMAIL with CEO_PASSWORD (safe to run again).
 * A platform login with the same email is retired, because sign-in would prefer the company user.
 */
import { PasswordHasher } from '@nestjs/authentication';
import type { Type } from '@nestjs/common';
import { NestFactory } from '@nestjs/core';
import { getDrizzleToken } from '@nestjs/drizzle';
import { and, asc, eq } from 'drizzle-orm';
import { AppModule } from '../../app.module.js';
import { PlatformService } from '../../platform/platform.service.js';
import { createCompanySchema } from '../../platform/platform.schemas.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import type { Database } from '../database.module.js';
import { companies, platformUsers, users } from '../schema/index.js';

const env = process.env;
const input = createCompanySchema.parse({
  name: env.COMPANY_NAME,
  slug: env.COMPANY_SLUG,
  tin: env.COMPANY_TIN,
  owner: { name: env.CEO_NAME, email: env.CEO_EMAIL },
});
const password = env.CEO_PASSWORD ?? '';
if (password.length < 12)
  throw new Error('CEO_PASSWORD needs 12 or more characters.');
if (
  password.toLowerCase().includes(input.owner.email.split('@')[0].toLowerCase())
)
  throw new Error("CEO_PASSWORD can't include the email name.");

const app = await NestFactory.createApplicationContext(AppModule, {
  logger: ['error', 'warn'],
  abortOnError: false,
});
try {
  const db = app.get<Database>(getDrizzleToken(), { strict: false });
  const email = input.owner.email.toLowerCase();
  const hasher = app.get(PasswordHasher as unknown as Type<PasswordHasher>, { strict: false });
  const passwordHash = await hasher.hash(password);
  const retired = await db
    .update(platformUsers)
    .set({ email: `retired-${Date.now()}@pec.invalid`, status: 'suspended' })
    .where(eq(platformUsers.email, email))
    .returning({ id: platformUsers.id });
  if (retired.length) console.log(`Retired the platform login ${email} so it can be the company CEO.`);

  const [existing] = await db.select({ id: companies.id }).from(companies).where(eq(companies.slug, input.slug));
  if (existing) {
    const [ceo] = await db.select({ id: users.id }).from(users).where(and(eq(users.companyId, existing.id), eq(users.role, 'ceo'))).orderBy(asc(users.createdAt)).limit(1);
    if (!ceo) throw new Error(`Company "${input.slug}" has no CEO user.`);
    await db.update(users).set({ email, name: input.owner.name, passwordHash, status: 'active' }).where(eq(users.id, ceo.id));
    console.log(`Company "${input.slug}" already existed; its CEO login is now ${email} and can sign in now.`);
  } else {
    const [actor] = await db
      .select({ id: platformUsers.id })
      .from(platformUsers)
      .where(and(eq(platformUsers.role, 'platform-owner'), eq(platformUsers.status, 'active')))
      .orderBy(asc(platformUsers.createdAt))
      .limit(1);
    if (!actor) throw new Error('Needs an active platform owner to record who created the company (run db:owner first).');
    const me = { userId: actor.id, companyId: '', role: 'ceo', departmentId: null, permissions: {}, approvalLimit: null, accessEndsAt: null, platformRole: 'platform-owner' } as unknown as SessionUser;
    const company = await app.get(PlatformService as Type<PlatformService>, { strict: false }).createCompany(me, input);
    await db.update(users).set({ passwordHash, status: 'active' }).where(eq(users.email, input.owner.email));
    console.log(`Created company "${input.name}" (${input.slug}, id ${company.id}); CEO ${email} can sign in now.`);
  }
} finally {
  await app.close();
}
