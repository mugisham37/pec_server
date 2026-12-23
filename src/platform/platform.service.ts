import { MfaService, SessionService } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, count, desc, eq, gt, ilike, inArray, isNull, lt, max, or } from 'drizzle-orm';
import { z } from 'zod';
import type { Database } from '../database/database.module.js';
import { auditQueue, companies, companyFeatures, companyProfile, events, impersonations, leases, orders, parties, platformAuditEvents, platformUsers, products, properties, providerCalls, sessions, users } from '../database/schema/index.js';
import { ROLE_LABELS } from '../domain/people.js';
import { LinksService } from '../identity/links.service.js';
import { CompanyBootstrapService } from '../org/company-bootstrap.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { IMPERSONATION_MS, platformKey } from '../shared/auth/session-auth.js';
import { CacheBus } from '../shared/cache-bus.js';
import { FEATURES, type Feature } from '../shared/features.js';
import { PlatformAuditService, type PlatformAuditInput } from '../shared/platform-audit.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { keyset, toPage, decodeCursor } from '../shared/pagination.js';
import { CompanyContext } from '../shared/tenancy.js';
import type { companiesQuery, createCompanySchema, impersonateSchema, modulesSchema, platformAuditQuery, platformUserSchema, platformUsersQuery } from './platform.schemas.js';

/** Cross-company by nature: uses the raw client. Every query on company data filters by companyId itself. */
@Injectable()
export class PlatformService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly audit: AuditService,
    private readonly links: LinksService,
    private readonly sessions: SessionService,
    private readonly mfa: MfaService,
    private readonly clock: Clock,
    private readonly bootstrap: CompanyBootstrapService,
    private readonly platformAudit: PlatformAuditService,
    private readonly bus: CacheBus,
  ) {}

  private actor = (me: SessionUser) => me.impersonating?.platformUserId ?? me.userId;

  /** Audit inside the affected company's own trail and in the platform's. */
  private async record(companyId: string, me: SessionUser, event: Parameters<AuditService['record']>[0]) {
    await CompanyContext.run({ companyId, userId: this.actor(me) }, () => this.audit.record(event));
    await this.log(me, { action: event.action, entity: event.entity, entityId: event.entityId, companyId, summary: event.summary ?? `${event.action} ${event.entity}`, reason: event.reason, detail: event.after });
  }

  private log(me: SessionUser, entry: Omit<PlatformAuditInput, 'actorId'>) {
    return this.platformAudit.record({ ...entry, actorId: this.actor(me) });
  }

  /** Enabled modules per company. */
  private async modules(ids: string[]) {
    const off = ids.length ? await this.db.select().from(companyFeatures).where(and(inArray(companyFeatures.companyId, ids), eq(companyFeatures.enabled, false))) : [];
    return (id: string): Feature[] => FEATURES.filter((f) => !off.some((r) => r.companyId === id && r.feature === f));
  }

  async listCompanies(query: z.output<typeof companiesQuery>) {
    const k = keyset(query.sort, { name: companies.name, status: companies.status, createdAt: companies.createdAt }, 'createdAt', companies.id, query.cursor);
    const rows = await this.db
      .select({ id: companies.id, name: companies.name, slug: companies.slug, status: companies.status, plan: companies.plan, createdAt: companies.createdAt, cursorKey: k.key })
      .from(companies)
      .where(and(query.status ? eq(companies.status, query.status) : undefined, query.q ? ilike(companies.name, `%${query.q}%`) : undefined, k.after))
      .orderBy(...k.orderBy)
      .limit(query.limit + 1);
    const page = k.page(rows, query.limit);
    const modules = await this.modules(page.items.map((c) => c.id));
    return { ...page, items: page.items.map((c) => ({ ...c, modules: modules(c.id) })) };
  }

  private async company(id: string) {
    const [row] = await this.db.select().from(companies).where(eq(companies.id, id));
    if (!row) throw new AppError('not-found', 'Company not found.');
    return row;
  }

  /** Detail: the company, its modules, how much it uses and whether it looks healthy. Counts only, no records. */
  async getCompany(id: string) {
    const company = await this.company(id);
    const of = async (table: typeof users | typeof parties | typeof properties | typeof leases | typeof events | typeof products | typeof orders | typeof auditQueue) =>
      (await this.db.select({ n: count() }).from(table).where(eq(table.companyId, id)))[0]!.n;
    const [modules, [seen], [open], [failed]] = await Promise.all([
      this.modules([id]),
      this.db.select({ at: max(users.lastLoginAt), active: count() }).from(users).where(and(eq(users.companyId, id), eq(users.status, 'active'))),
      this.db.select({ n: count() }).from(sessions).where(and(eq(sessions.companyId, id), isNull(sessions.revokedAt), gt(sessions.expiresAt, this.clock.now()))),
      this.db.select({ n: count() }).from(providerCalls).where(and(eq(providerCalls.companyId, id), eq(providerCalls.ok, false), gt(providerCalls.createdAt, new Date(this.clock.now().getTime() - 86_400_000)))),
    ]);
    const [userCount, partyCount, propertyCount, leaseCount, eventCount, productCount, orderCount, queuedAudit] = await Promise.all([users, parties, properties, leases, events, products, orders, auditQueue].map(of));
    return {
      ...company,
      modules: modules(id),
      usage: { users: userCount, parties: partyCount, properties: propertyCount, leases: leaseCount, events: eventCount, products: productCount, orders: orderCount },
      health: { activeUsers: seen!.active, lastLoginAt: seen!.at, openSessions: open!.n, failedProviderCalls24h: failed!.n, queuedAuditEvents: queuedAudit },
    };
  }

  async companyUsers(companyId: string, query: z.output<typeof platformUsersQuery>) {
    await this.company(companyId);
    const k = keyset(query.sort, { name: users.name, email: users.email, createdAt: users.createdAt }, 'name', users.id, query.cursor);
    const rows = await this.db
      .select({ id: users.id, name: users.name, email: users.email, role: users.role, status: users.status, mfa: users.mfa, lastLoginAt: users.lastLoginAt, cursorKey: k.key })
      .from(users)
      .where(and(eq(users.companyId, companyId), isNull(users.revokedAt), query.status ? eq(users.status, query.status) : undefined, query.q ? or(ilike(users.name, `%${query.q}%`), ilike(users.email, `%${query.q}%`)) : undefined, k.after))
      .orderBy(...k.orderBy)
      .limit(query.limit + 1);
    return k.page(rows, query.limit);
  }

  async setModules(me: SessionUser, id: string, input: z.output<typeof modulesSchema>) {
    const company = await this.company(id);
    const before = (await this.modules([id]))(id);
    await this.db.transaction(async (tx) => {
      for (const feature of FEATURES) {
        const enabled = input.modules.includes(feature);
        await tx
          .insert(companyFeatures)
          .values({ companyId: id, feature, enabled })
          .onConflictDoUpdate({ target: [companyFeatures.companyId, companyFeatures.feature], set: { enabled, updatedAt: this.clock.now() } });
      }
      if (input.plan) await tx.update(companies).set({ plan: input.plan }).where(eq(companies.id, id));
    });
    await this.bus.bust();
    await this.record(id, me, { action: 'update', entity: 'company', entityId: id, summary: `Set modules of ${company.name}`, before: { modules: before, plan: company.plan }, after: { modules: input.modules, plan: input.plan ?? company.plan } });
    return this.getCompany(id);
  }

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
    // No session sweep needed: SessionAuth rejects users of a non-active company once its 2 s cache is cleared.
    await this.bus.bust();
    await this.record(id, me, { action: 'update', entity: 'company', entityId: id, before: { status: before.status }, after: { status }, reason });
    return this.company(id);
  }

  async resetTwoStep(me: SessionUser, companyId: string, userId: string, reason: string) {
    const [user] = await this.db.select({ id: users.id }).from(users).where(and(eq(users.id, userId), eq(users.companyId, companyId)));
    if (!user) throw new AppError('not-found', 'User not found.');
    await this.mfa.disable(userId);
    await this.db.update(users).set({ mfa: false }).where(eq(users.id, userId));
    await this.bus.bust();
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
    await this.log(me, { action: 'create', entity: 'platform-user', entityId: user.id, summary: `Invited ${user.email} as ${user.role}` });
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
    await this.bus.bust();
    await this.log(me, { action: 'update', entity: 'platform-user', entityId: id, summary: `Set platform user to ${status}` });
  }

  async setPlatformUserRole(me: SessionUser, id: string, role: 'platform-owner' | 'platform-support') {
    if (id === this.actor(me)) throw new AppError('forbidden', "You can't change your own role.");
    const rows = await this.db.update(platformUsers).set({ role }).where(eq(platformUsers.id, id)).returning({ id: platformUsers.id });
    if (!rows.length) throw new AppError('not-found', 'Platform user not found.');
    await this.bus.bust();
    await this.log(me, { action: 'permission-change', entity: 'platform-user', entityId: id, summary: `Set platform role to ${role}` });
  }

  async listAudit(query: z.output<typeof platformAuditQuery>) {
    const before = query.cursor ? decodeCursor(query.cursor, z.number().int()) : undefined;
    const rows = await this.db
      .select({ seq: platformAuditEvents.seq, at: platformAuditEvents.at, action: platformAuditEvents.action, entity: platformAuditEvents.entity, entityId: platformAuditEvents.entityId, summary: platformAuditEvents.summary, reason: platformAuditEvents.reason, actor: platformUsers.email, company: companies.name })
      .from(platformAuditEvents)
      .leftJoin(platformUsers, eq(platformUsers.id, platformAuditEvents.actorId))
      .leftJoin(companies, eq(companies.id, platformAuditEvents.companyId))
      .where(and(query.companyId ? eq(platformAuditEvents.companyId, query.companyId) : undefined, before === undefined ? undefined : lt(platformAuditEvents.seq, before)))
      .orderBy(desc(platformAuditEvents.seq))
      .limit(query.limit + 1);
    const page = toPage(rows, query.limit, (r) => r.seq);
    return { ...page, items: page.items.map((r) => ({ ...r, id: String(r.seq), actor: r.actor ?? 'unknown' })) };
  }

  verifyAudit = () => this.platformAudit.verify();

  /** The support session this platform user has open, for the console banner. */
  async currentImpersonation(me: SessionUser) {
    const [row] = await this.db
      .select({ id: impersonations.id, companyId: companies.id, company: companies.name, user: users.name, readOnly: impersonations.readOnly, reason: impersonations.reason, startedAt: impersonations.startedAt })
      .from(impersonations)
      .innerJoin(companies, eq(companies.id, impersonations.companyId))
      .innerJoin(users, eq(users.id, impersonations.targetUserId))
      .where(and(eq(impersonations.platformUserId, this.actor(me)), isNull(impersonations.endedAt), gt(impersonations.startedAt, new Date(this.clock.now().getTime() - IMPERSONATION_MS))))
      .orderBy(desc(impersonations.startedAt))
      .limit(1);
    return { session: row ? { ...row, endsAt: new Date(row.startedAt.getTime() + IMPERSONATION_MS) } : null };
  }

  async impersonate(me: SessionUser, input: z.output<typeof impersonateSchema>) {
    const company = await this.company(input.companyId);
    if (company.status !== 'active') throw new AppError('conflict', 'That company is not active.');
    const admins = (await this.admins(company.id)).filter((u) => u.status === 'active');
    const target = input.userId ? admins.find((u) => u.id === input.userId) : admins.find((u) => u.role === 'ceo');
    if (!target) throw new AppError('not-found', 'No active company admin to impersonate.');
    const platformUserId = this.actor(me);
    await this.endImpersonation(me);
    // Support sessions that may change data are for owners only; support staff look.
    if (!input.readOnly && me.platformRole !== 'platform-owner') throw new AppError('forbidden', 'Only a platform owner can start a session that changes data.');
    const [row] = await this.db
      .insert(impersonations)
      .values({ platformUserId, companyId: company.id, targetUserId: target.id, reason: input.reason, readOnly: input.readOnly, createdBy: platformUserId })
      .returning();
    await this.bus.bust();
    await this.record(company.id, me, { action: 'login', entity: 'impersonation', entityId: row.id, reason: input.reason, after: { readOnly: row.readOnly, targetUserId: target.id } });
    return { id: row.id, companyId: company.id, userId: target.id, readOnly: row.readOnly, startedAt: row.startedAt };
  }

  async endImpersonation(me: SessionUser) {
    const open = await this.db
      .update(impersonations)
      .set({ endedAt: this.clock.now() })
      .where(and(eq(impersonations.platformUserId, this.actor(me)), isNull(impersonations.endedAt)))
      .returning();
    if (open.length) await this.bus.bust();
    for (const row of open) await this.record(row.companyId, me, { action: 'update', entity: 'impersonation', entityId: row.id, reason: 'Impersonation ended' });
  }
}
