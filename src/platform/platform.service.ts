import { MfaService, SessionService } from '@nestjs/authentication';
import { Injectable, Logger } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, eq, ilike, inArray, isNull, or } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database } from '../database/database.module.js';
import { companies, companyProfile, impersonations, platformUsers, users } from '../database/schema/index.js';
import { ROLE_LABELS } from '../domain/people.js';
import { LinksService } from '../identity/links.service.js';
import { CompanyBootstrapService } from '../org/company-bootstrap.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { platformKey } from '../shared/auth/session-auth.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { keyset } from '../shared/pagination.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { companiesQuery, createCompanySchema, impersonateSchema, platformUserSchema, platformUsersQuery } from './platform.schemas.js';

/** Cross-company by nature: uses the raw client. Every query on company data filters by companyId itself. */
@Injectable()
export class PlatformService {
  private readonly logger = new Logger('Platform');

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly audit: AuditService,
    private readonly links: LinksService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly clock: Clock,
    private readonly bootstrap: CompanyBootstrapService,
  ) {}

  private actor = (me: SessionUser) => me.impersonating?.platformUserId ?? me.userId;

  /** Audit inside the affected company's own trail. */
  private record(companyId: string, me: SessionUser, event: Parameters<AuditService['record']>[0]) {
    return CompanyContext.run({ companyId, userId: this.actor(me) }, () => this.audit.record(event));
  }

  async listCompanies(query: z.output<typeof companiesQuery>) {
    const k = keyset(query.sort, { name: companies.name, status: companies.status, createdAt: companies.createdAt }, 'createdAt', companies.id, query.cursor);
    const rows = await this.db
      .select({ id: companies.id, name: companies.name, slug: companies.slug, status: companies.status, createdAt: companies.createdAt, cursorKey: k.key })
      .from(companies)
      .where(and(query.status ? eq(companies.status, query.status) : undefined, query.q ? ilike(companies.name, `%${query.q}%`) : undefined, k.after))
      .orderBy(...k.orderBy)
      .limit(query.limit + 1);
    return k.page(rows, query.limit);
  }

  private async company(id: string) {
    const [row] = await this.db.select().from(companies).where(eq(companies.id, id));
    if (!row) throw new AppError('not-found', 'Company not found.');
    return row;
  }

  getCompany = (id: string) => this.company(id);

  /** Metadata only: who the administrators are (for support and impersonation). */
  async admins(companyId: string) {
    await this.company(companyId);
    return this.db
      .select({ id: users.id, name: users.name, email: users.email, role: users.role, status: users.status, mfa: users.mfa })
      .from(users)
      .where(and(eq(users.companyId, companyId), inArray(users.role, ['ceo', 'system-admin']), isNull(users.revokedAt)));
  }

  async createCompany(me: SessionUser, input: z.output<typeof createCompanySchema>) {
    const companyId = uuidv7();
    const ownerId = uuidv7();
    const createdBy = this.actor(me);
    await this.db.transaction(async (tx) => {
      await tx.insert(companies).values({ id: companyId, name: input.name, slug: input.slug, createdBy });
      await tx.insert(companyProfile).values({ companyId, name: input.name, tin: input.tin, createdBy });
      await tx.insert(users).values({
        id: ownerId,
        companyId,
        slug: `owner-${ownerId.slice(-6)}`,
        name: input.owner.name,
        email: input.owner.email,
        role: 'ceo',
        title: ROLE_LABELS.ceo,
        invitedAt: this.clock.now(),
        createdBy,
      });
      await this.bootstrap.provision(tx, companyId, ownerId, createdBy);
    });
    await this.record(companyId, me, { action: 'create', entity: 'company', entityId: companyId, after: { name: input.name } });
    await this.links.send('invite', ownerId, input.owner.email);
    return this.company(companyId);
  }

  async setCompanyStatus(me: SessionUser, id: string, status: 'active' | 'suspended' | 'archived', reason: string) {
    const before = await this.company(id);
    if (before.status === 'archived') throw new AppError('conflict', 'An archived company cannot change.');
    await this.db.update(companies).set({ status, suspendedAt: status === 'suspended' ? this.clock.now() : null }).where(eq(companies.id, id));
    // No session sweep needed: SessionAuth rejects users of a non-active company on every request.
    await this.record(id, me, { action: 'update', entity: 'company', entityId: id, before: { status: before.status }, after: { status }, reason });
    return this.company(id);
  }

  async resetTwoStep(me: SessionUser, companyId: string, userId: string, reason: string) {
    const [user] = await this.db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), eq(users.companyId, companyId)));
    if (!user) throw new AppError('not-found', 'User not found.');
    await this.mfa.disable(userId);
    await this.db.update(users).set({ mfa: false }).where(eq(users.id, userId));
    await this.sessions.revokeAll(userId);
    await this.record(companyId, me, { action: 'update', entity: 'user', entityId: userId, reason: `2-step reset by platform: ${reason}` });
  }

  async listPlatformUsers(query: z.output<typeof platformUsersQuery>) {
    const k = keyset(query.sort, { name: platformUsers.name, email: platformUsers.email, createdAt: platformUsers.createdAt }, 'createdAt', platformUsers.id, query.cursor);
    const rows = await this.db
      .select({ id: platformUsers.id, name: platformUsers.name, email: platformUsers.email, role: platformUsers.role, status: platformUsers.status, lastLoginAt: platformUsers.lastLoginAt, cursorKey: k.key })
      .from(platformUsers)
      .where(and(query.status ? eq(platformUsers.status, query.status) : undefined, query.q ? or(ilike(platformUsers.name, `%${query.q}%`), ilike(platformUsers.email, `%${query.q}%`)) : undefined, k.after))
      .orderBy(...k.orderBy)
      .limit(query.limit + 1);
    return k.page(rows, query.limit);
  }

  async invitePlatformUser(me: SessionUser, input: z.output<typeof platformUserSchema>) {
    const [taken] = await this.db.select({ id: users.id }).from(users).where(eq(users.email, input.email));
    if (taken) throw new AppError('conflict', 'That email belongs to a company user.');
    const [user] = await this.db
      .insert(platformUsers)
      .values({ ...input, status: 'invited', createdBy: this.actor(me) })
      .returning({ id: platformUsers.id, name: platformUsers.name, email: platformUsers.email, role: platformUsers.role, status: platformUsers.status });
    await this.links.send('invite', platformKey(user.id), user.email);
    // shortcut: no platform audit table, so platform-user changes are only logged.
    this.logger.log(`platform user ${user.id} (${user.role}) invited by ${this.actor(me)}`);
    return user;
  }

  async setPlatformUserStatus(me: SessionUser, id: string, status: 'active' | 'suspended') {
    if (id === this.actor(me)) throw new AppError('forbidden', "You can't change your own status.");
    const rows = await this.db
      .update(platformUsers)
      .set({ status })
      .where(and(eq(platformUsers.id, id), inArray(platformUsers.status, ['active', 'suspended'])))
      .returning({ id: platformUsers.id });
    if (!rows.length) throw new AppError('not-found', 'Platform user not found.');
    if (status === 'suspended') await this.sessions.revokeAll(platformKey(id));
    this.logger.log(`platform user ${id} set to ${status} by ${this.actor(me)}`);
  }

  async impersonate(me: SessionUser, input: z.output<typeof impersonateSchema>) {
    const company = await this.company(input.companyId);
    if (company.status !== 'active') throw new AppError('conflict', 'That company is not active.');
    const admins = (await this.admins(company.id)).filter((u) => u.status === 'active');
    const target = input.userId ? admins.find((u) => u.id === input.userId) : admins.find((u) => u.role === 'ceo');
    if (!target) throw new AppError('not-found', 'No active company admin to impersonate.');
    const platformUserId = this.actor(me);
    await this.endImpersonation(me);
    const [row] = await this.db
      .insert(impersonations)
      .values({ platformUserId, companyId: company.id, targetUserId: target.id, reason: input.reason, readOnly: input.readOnly, createdBy: platformUserId })
      .returning();
    await this.record(company.id, me, { action: 'login', entity: 'impersonation', entityId: row.id, reason: input.reason, after: { readOnly: row.readOnly, targetUserId: target.id } });
    return { id: row.id, companyId: company.id, userId: target.id, readOnly: row.readOnly, startedAt: row.startedAt };
  }

  async endImpersonation(me: SessionUser) {
    const open = await this.db
      .update(impersonations)
      .set({ endedAt: this.clock.now() })
      .where(and(eq(impersonations.platformUserId, this.actor(me)), isNull(impersonations.endedAt)))
      .returning();
    for (const row of open) await this.record(row.companyId, me, { action: 'update', entity: 'impersonation', entityId: row.id, reason: 'Impersonation ended' });
  }
}
