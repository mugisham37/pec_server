import { MfaService, PasswordHasher, SessionService, SignInService } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, desc, eq, gte, inArray, isNotNull, isNull, lt, lte, or } from 'drizzle-orm';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Database } from '../database/database.module.js';
import { auditEvents, companies, companyProfile, delegations, notifications, platformUsers, sessions, trustedDevices, userPreferences, users } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { can, grantFor, MODULES, type Module } from '../domain/permissions.js';
import type { RoleSlug } from '../domain/people.js';
import { defaultPreferences } from '../domain/settings.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import { blindIndex, decrypt, encrypt } from '../shared/auth/secrets.js';
import { platformKey } from '../shared/auth/session-auth.js';
import { assertCan, mfaRequired, toPermissionUser, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { toPage } from '../shared/pagination.js';
import { delegateChoices, type Delegator } from './delegation.js';
import { DelegationsService } from './delegations.service.js';
import type { changePasswordSchema, displaySchema, inboxQuery, notificationPrefsSchema, outOfOfficeSchema, PageQueryIn, updateMeSchema } from './identity.schemas.js';
import { after } from './users.service.js';

const START_PAGES: Record<string, Module | undefined> = {
  '/': undefined,
  '/dashboard': 'reports',
  '/approvals': 'approvals',
  '/requisitions': 'requisitions',
  '/finance': 'transactions',
  '/real-estate': 'real-estate',
  '/events': 'events',
  '/ecommerce': 'ecommerce',
};
const IDLE_MS = 12 * 3_600_000;

/** The signed-in user's own records only. */
@Injectable()
export class MeService {
  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly tx: TxService,
    private readonly config: ConfigService<Env, true>,
    private readonly clock: Clock,
    private readonly hasher: PasswordHasher,
    private readonly sessionService: SessionService,
    private readonly signIns: SignInService,
    private readonly mfa: MfaService,
    private readonly audit: AuditService,
    private readonly delegationsService: DelegationsService,
    private readonly notify: NotifyService,
  ) {}

  /** Credentials and sessions belong to the person, never to whoever impersonates them. */
  private key(me: SessionUser) {
    if (me.impersonating) throw new AppError('forbidden', 'Not available while impersonating.');
    return me.companyId ? me.userId : platformKey(me.userId);
  }

  private async record(me: SessionUser, reason: string) {
    // Platform users have no company audit trail.
    if (me.companyId) await this.audit.record({ action: 'update', entity: 'user', entityId: me.userId, reason });
  }

  private async own(me: SessionUser) {
    const [user] = await this.tx.withTx((tx) => tx.select().from(users).where(eq(users.id, me.userId)));
    return user;
  }

  async get(me: SessionUser) {
    const flags = { mfa: me.mfa, mfaEnrolmentRequired: !me.mfa && mfaRequired(me), platformRole: me.platformRole, impersonating: me.impersonating };
    if (!me.companyId) {
      const [admin] = await this.db.select().from(platformUsers).where(eq(platformUsers.id, me.userId));
      return { user: { id: admin.id, name: admin.name, email: admin.email }, company: null, permissions: null, ...flags };
    }
    const user = await this.own(me);
    const [company] = await this.tx.withTx((tx) =>
      tx
        .select({ id: companies.id, name: companies.name, status: companies.status, profile: companyProfile })
        .from(companies)
        .leftJoin(companyProfile, eq(companyProfile.companyId, companies.id))
        .where(eq(companies.id, me.companyId)),
    );
    const permissionUser = toPermissionUser(me);
    const today = this.clock.today();
    const [manager] = user.managerId
      ? await this.tx.withTx((tx) => tx.select({ id: users.id, name: users.name, role: users.role }).from(users).where(eq(users.id, user.managerId!)))
      : [];
    return {
      manager: manager ?? null,
      user: {
        id: user.id,
        slug: user.slug,
        name: user.name,
        email: user.email,
        phone: user.phoneEnc ? decrypt(this.config.get('PII_KEY', { infer: true }), user.phoneEnc) : null,
        title: user.title,
        role: me.role,
        department: me.departmentId,
        approvalLimit: me.approvalLimit,
        accessEndsAt: me.accessEndsAt,
        twoStepEnabled: user.mfa,
        version: user.version,
      },
      company,
      permissions: Object.fromEntries(MODULES.map((m) => [m, grantFor(permissionUser, m, me.permissions)])),
      preferences: await this.preferences(me),
      delegations: { given: await this.delegationsService.active(me.userId, today, 'from'), received: await this.delegationsService.active(me.userId, today) },
      ...flags,
    };
  }

  async update(me: SessionUser, input: z.output<typeof updateMeSchema>, version?: number) {
    this.key(me);
    const user = await this.own(me);
    const pii = this.config.get('PII_KEY', { infer: true });
    const rows = await this.tx.withTx((tx) =>
      tx
        .update(users)
        .set({
          ...(input.name && { name: input.name }),
          ...(input.title !== undefined && { title: input.title }),
          ...(input.phone && { phoneEnc: encrypt(pii, input.phone), phoneBidx: blindIndex(pii, input.phone.replaceAll(' ', '')) }),
          version: user.version + 1,
        })
        .where(and(eq(users.id, me.userId), eq(users.version, version ?? user.version)))
        .returning(),
    );
    if (!rows.length) throw new AppError('conflict', 'Your details changed elsewhere. Reload and try again.');
    await this.record(me, 'Updated my profile');
    return (await this.get(me)).user;
  }

  async changePassword(me: SessionUser, sessionId: string, input: z.output<typeof changePasswordSchema>) {
    const userKey = this.key(me);
    const user = await this.own(me);
    if (!(await this.hasher.verify(input.current, user.passwordHash))) throw new AppError('invalid', 'Current password is wrong.');
    if (input.next === input.current) throw new AppError('invalid', 'Pick a new password.');
    if (input.next.toLowerCase().includes(user.email.split('@')[0].toLowerCase())) throw new AppError('invalid', "Don't include your email in the password.");
    const passwordHash = await this.hasher.hash(input.next);
    const others = (await this.sessionService.list(userKey)).filter((s) => s.id !== sessionId).length;
    await this.tx.withTx(async (tx) => {
      await tx.update(users).set({ passwordHash }).where(eq(users.id, me.userId));
      await tx.delete(trustedDevices).where(eq(trustedDevices.userId, me.userId));
      await this.savePrefs(me, { passwordChangedAt: this.clock.now() });
      await this.record(me, 'Changed password');
    });
    await this.sessionService.revokeAll(userKey, { except: sessionId });
    return { signedOut: others };
  }

  /* second factor */

  async security(me: SessionUser) {
    const userKey = this.key(me);
    const [prefs] = await this.tx.withTx((tx) => tx.select().from(userPreferences).where(eq(userPreferences.userId, me.userId)));
    return {
      twoStepEnabled: await this.mfa.isEnrolled(userKey),
      backupCodesLeft: await this.mfa.remainingRecoveryCodes(userKey),
      passwordChangedAt: prefs?.passwordChangedAt ?? null,
    };
  }

  /** Replacing a working authenticator needs a session that already passed it. */
  async setupTwoStep(me: SessionUser) {
    const userKey = this.key(me);
    const replace = await this.mfa.isEnrolled(userKey);
    if (replace && !me.mfa) throw new AppError('forbidden', 'Sign in with your current authenticator first.');
    const table = me.companyId ? users : platformUsers;
    const [row] = await this.db.select({ email: table.email }).from(table).where(eq(table.id, me.userId));
    return this.mfa.enroll(userKey, row.email, { replace });
  }

  /** The session id rotates here: the client calls GET /me again to get the new CSRF cookie. */
  async enableTwoStep(me: SessionUser, code: string) {
    const userKey = this.key(me);
    if (!(await this.signIns.confirmMfa(userKey, code))) throw new AppError('invalid', "That code didn't work. Try the newest code from your app.");
    await this.record(me, 'Turned on 2-step verification');
    return { backupCodes: await this.mfa.generateRecoveryCodes(userKey) };
  }

  /** Codes are stored hashed: they can be replaced, never shown again. */
  async backupCodes(me: SessionUser, otp: string, regenerate: boolean) {
    const userKey = this.key(me);
    if (!(await this.mfa.verifyTotp(userKey, otp))) throw new AppError('invalid', "That code didn't work. Use the newest code from your app.");
    if (!regenerate) return { remaining: await this.mfa.remainingRecoveryCodes(userKey) };
    const codes = await this.mfa.generateRecoveryCodes(userKey);
    await this.record(me, 'Made new backup codes');
    return { codes, remaining: codes.length };
  }

  /* sessions */

  private rows(me: SessionUser) {
    return this.tx.withTx((tx) =>
      tx
        .select()
        .from(sessions)
        .where(and(eq(sessions.userId, me.userId), isNull(sessions.revokedAt), gte(sessions.expiresAt, this.clock.now()), gte(sessions.lastSeenAt, new Date(this.clock.now().getTime() - IDLE_MS))))
        .orderBy(desc(sessions.lastSeenAt)),
    );
  }

  private async session(me: SessionUser, id: string) {
    const row = (await this.rows(me)).find((s) => s.id === id);
    if (!row) throw new AppError('not-found', 'That session has already ended.');
    return row;
  }

  async listSessions(me: SessionUser, current: string) {
    this.key(me);
    const items = (await this.rows(me)).map((s) => ({
      id: s.id,
      device: s.device,
      browser: s.browser,
      os: s.os,
      ip: s.ip,
      startedAt: s.createdAt,
      lastSeenAt: s.lastSeenAt,
      trusted: s.trusted,
      current: s.tokenHash === current,
    }));
    return { items, nextCursor: null };
  }

  async revokeSession(me: SessionUser, current: string, id: string) {
    const userKey = this.key(me);
    const row = await this.session(me, id);
    if (row.tokenHash === current) throw new AppError('invalid', 'Use Sign out to end this session.');
    await this.sessionService.revoke(row.tokenHash, { userId: userKey });
    await this.record(me, `Signed out ${row.device ?? 'a device'}`);
  }

  async revokeOthers(me: SessionUser, current: string) {
    const userKey = this.key(me);
    const count = (await this.rows(me)).filter((s) => s.tokenHash !== current).length;
    await this.sessionService.revokeAll(userKey, { except: current });
    if (count) await this.record(me, `Signed out of ${count} other sessions`);
    return { count };
  }

  async untrust(me: SessionUser, id: string) {
    this.key(me);
    const row = await this.session(me, id);
    if (row.trustedDeviceId) {
      const device = row.trustedDeviceId;
      await this.tx.withTx(async (tx) => {
        await tx.delete(trustedDevices).where(eq(trustedDevices.id, device));
        await tx.update(sessions).set({ trusted: false, trustedDeviceId: null }).where(eq(sessions.trustedDeviceId, device));
        await this.record(me, 'Stopped trusting a device');
      });
    }
  }

  /* preferences */

  async preferences(me: SessionUser) {
    const defaults = defaultPreferences({ id: me.userId, role: me.role }, '');
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(userPreferences).where(eq(userPreferences.userId, me.userId));
      return {
        notifications: await this.notify.preferences(tx, me.userId, me.role),
        digest: row?.digest ?? defaults.digest,
        quietHours: row?.quietHours ?? null,
        display: (row?.display ?? defaults.display) as z.output<typeof displaySchema>,
        outOfOffice: (row?.outOfOffice ?? null) as z.output<typeof outOfOfficeSchema> | null,
      };
    });
  }

  private savePrefs(me: SessionUser, values: Partial<typeof userPreferences.$inferInsert>) {
    const display = defaultPreferences({ id: me.userId, role: me.role }, '').display;
    return this.tx.withTx((tx) =>
      tx
        .insert(userPreferences)
        .values({ display, ...values, userId: me.userId, companyId: me.companyId })
        .onConflictDoUpdate({ target: userPreferences.userId, set: { ...values, updatedAt: this.clock.now() } }),
    );
  }

  async saveDisplay(me: SessionUser, display: z.output<typeof displaySchema>) {
    const module = START_PAGES[display.startPage];
    const allowed = display.startPage in START_PAGES && (!module || can(toPermissionUser(me), module, 'view', { asOf: this.clock.today(), grants: me.permissions }));
    if (!allowed) throw new AppError('invalid', 'Pick a start page you can open.');
    await this.tx.withTx(async () => {
      await this.savePrefs(me, { display });
      await this.record(me, 'Changed display settings');
    });
    return this.preferences(me);
  }

  async saveNotifications(me: SessionUser, input: z.output<typeof notificationPrefsSchema>) {
    await this.tx.withTx(async (tx) => {
      await this.notify.savePreferences(tx, me.userId, input.notifications);
      await this.savePrefs(me, { digest: input.digest, quietHours: input.quietHours ?? null });
      await this.record(me, 'Changed notification settings');
    });
    return this.preferences(me);
  }

  /* notification inbox */

  async inbox(me: SessionUser, query: z.output<typeof inboxQuery>) {
    const before = after(query.cursor);
    const tab = query.tab === 'unread' ? isNull(notifications.readAt) : query.tab === 'done' ? isNotNull(notifications.doneAt) : isNull(notifications.doneAt);
    const awake = query.tab === 'done' ? undefined : or(isNull(notifications.snoozedUntil), lte(notifications.snoozedUntil, this.clock.now()));
    const rows = await this.tx.withTx((tx) =>
      tx
        .select()
        .from(notifications)
        .where(and(eq(notifications.userId, me.userId), tab, awake, before ? lt(notifications.id, before) : undefined))
        .orderBy(desc(notifications.id))
        .limit(query.limit + 1),
    );
    return toPage(rows, query.limit, (n) => ({ id: n.id }));
  }

  /** All unread when `ids` is omitted. Returns the ids changed, for Undo. */
  async markRead(me: SessionUser, read: boolean, ids?: string[]) {
    const rows = await this.tx.withTx((tx) =>
      tx
        .update(notifications)
        .set({ readAt: read ? this.clock.now() : null })
        .where(and(eq(notifications.userId, me.userId), read ? isNull(notifications.readAt) : isNotNull(notifications.readAt), ids && inArray(notifications.id, ids)))
        .returning({ id: notifications.id }),
    );
    return { ids: rows.map((r) => r.id) };
  }

  /* out of office */

  async delegates(me: SessionUser, on = this.clock.today()) {
    const rows = await this.tx.withTx((tx) =>
      tx
        .select({ user: users, away: userPreferences.outOfOffice })
        .from(users)
        .leftJoin(userPreferences, eq(userPreferences.userId, users.id))
        .where(isNull(users.revokedAt)),
    );
    const all: Delegator[] = rows.map(({ user }) => ({
      id: user.id,
      name: user.name,
      role: user.role as RoleSlug,
      departmentId: user.departmentId,
      approvalLimit: user.approvalLimit === null ? undefined : Number(user.approvalLimit),
      status: user.status,
    }));
    const away = rows.flatMap(({ user, away: ooo }) => (ooo ? [{ userId: user.id, to: (ooo as { to: string }).to }] : []));
    const from: Delegator = { id: me.userId, name: '', role: me.role, departmentId: me.departmentId, approvalLimit: me.approvalLimit, status: 'active' };
    return delegateChoices(from, all, away, on);
  }

  async saveOutOfOffice(me: SessionUser, input: z.output<typeof outOfOfficeSchema> | null) {
    this.key(me);
    const today = this.clock.today();
    if (input) {
      assertCan(me, 'approvals', 'approve', { asOf: today });
      if (input.from < today) throw new AppError('invalid', 'Pick a date from today.');
      if (input.delegateId === me.userId) throw new AppError('invalid', "You can't delegate to yourself.");
      const pick = (await this.delegates(me, input.from)).find((d) => d.id === input.delegateId);
      if (!pick) throw new AppError('invalid', 'Choose someone who can approve.');
      if (pick.disabledReason) throw new AppError('conflict', `${pick.name} is ${pick.disabledReason}.`);
    }
    await this.tx.withTx(async (tx) => {
      await this.savePrefs(me, { outOfOffice: input });
      await tx.delete(delegations).where(and(eq(delegations.fromId, me.userId), gte(delegations.end, today)));
      if (input) await tx.insert(delegations).values({ companyId: me.companyId, createdBy: me.userId, fromId: me.userId, toId: input.delegateId, start: input.from, end: input.to });
      await this.record(me, input ? `Out of office ${input.from} to ${input.to}` : 'Turned off out of office');
    });
    return this.preferences(me);
  }

  async activity(me: SessionUser, query: PageQueryIn) {
    if (me.companyId) await this.audit.drain();
    const before = after(query.cursor);
    const rows = await this.tx.withTx((tx) =>
      tx
        .select({ id: auditEvents.id, at: auditEvents.at, action: auditEvents.action, entityType: auditEvents.entityType, entityId: auditEvents.entityId, entityRef: auditEvents.entityRef, summary: auditEvents.summary, onBehalfOfId: auditEvents.onBehalfOfId, actorId: auditEvents.actorId, module: auditEvents.module, device: auditEvents.device })
        .from(auditEvents)
        .where(and(or(eq(auditEvents.actorId, me.userId), eq(auditEvents.onBehalfOfId, me.userId)), before ? lt(auditEvents.id, before) : undefined))
        .orderBy(desc(auditEvents.id))
        .limit(query.limit + 1),
    );
    return toPage(rows, query.limit, (e) => ({ id: e.id }));
  }
}
