import { SessionService } from '@nestjs/authentication';
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import { grantFor, userChangeError, type PermissionUser } from '../domain/permissions.js';
import { ROLE_LABELS, type RoleSlug } from '../domain/people.js';
import { approvalLimit } from '../domain/rules.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { blindIndex, decrypt, encrypt } from '../shared/auth/secrets.js';
import { toPermissionUser, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { decodeCursor, toPage } from '../shared/pagination.js';
import type { inviteSchema, PageQueryIn, updateUserSchema, usersQuery } from './identity.schemas.js';
import { LinksService } from './links.service.js';
import { UsersRepository, type UserRow } from './users.repository.js';

const DEPARTMENT_ROLES: RoleSlug[] = ['department-manager', 'department-staff', 'door-staff'];
const OPERATING = ['real-estate', 'events', 'ecommerce'];
export const idCursor = z.object({ id: z.uuid() });
export const after = (cursor?: string) => (cursor ? decodeCursor(cursor, idCursor).id : undefined);

type Member = { role: RoleSlug; department?: string | null; accessEndsAt?: string | null };

@Injectable()
export class UsersService {
  constructor(
    private readonly repo: UsersRepository,
    private readonly links: LinksService,
    private readonly sessions: SessionService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
    private readonly clock: Clock,
  ) {}

  view(u: UserRow) {
    const key = this.config.get('PII_KEY', { infer: true });
    return {
      id: u.id,
      slug: u.slug,
      name: u.name,
      email: u.email,
      phone: u.phoneEnc ? decrypt(key, u.phoneEnc) : null,
      role: u.role,
      department: u.departmentId,
      title: u.title,
      status: u.status,
      mfa: u.mfa,
      managerId: u.managerId,
      approvalLimit: u.approvalLimit,
      accessEndsAt: u.accessEndsAt,
      lastLoginAt: u.lastLoginAt,
      invitedAt: u.invitedAt,
      createdAt: u.createdAt,
      version: u.version,
    };
  }

  private scopedDepartment(me: SessionUser) {
    const g = grantFor({ role: me.role, department: toPermissionUser(me).department }, 'users', me.permissions);
    return (g.scope ?? (g.level === 'department' ? 'department' : undefined)) === 'department' ? (me.departmentId ?? undefined) : undefined;
  }

  async list(me: SessionUser, query: z.output<typeof usersQuery>) {
    const scoped = this.scopedDepartment(me);
    if (scoped && query.department && !query.department.includes(scoped as 'finance')) return { items: [], nextCursor: null, counts: [] };
    const filter = { ...query, department: scoped ? [scoped] : query.department };
    const page = await this.repo.list(filter, query.limit);
    // First page only.
    const counts = query.cursor ? undefined : await this.repo.counts(filter);
    return { ...page, items: page.items.map((u) => this.view(u)), counts };
  }

  private async row(id: string) {
    const user = await this.repo.find(id);
    if (!user || user.revokedAt) throw new AppError('not-found', 'User not found.');
    return user;
  }

  async get(me: SessionUser, id: string) {
    const user = await this.row(id);
    const scoped = this.scopedDepartment(me);
    if (scoped && user.departmentId !== scoped) throw new AppError('not-found', 'User not found.');
    return this.view(user);
  }

  async loginEvents(userId: string, query: PageQueryIn) {
    const rows = await this.repo.loginEvents(userId, query.limit + 1, after(query.cursor));
    return toPage(rows, query.limit, (e) => ({ id: e.id }));
  }

  private async assertMember(me: SessionUser, m: Member, managerId?: string | null) {
    if (DEPARTMENT_ROLES.includes(m.role) && !OPERATING.includes(m.department ?? '')) throw new AppError('invalid', 'Choose a department for this role.');
    if (m.role === 'auditor' && !(m.accessEndsAt && m.accessEndsAt > this.clock.today())) throw new AppError('invalid', 'Auditor access needs an end date after today.');
    if (m.role === 'ceo' && me.role !== 'ceo') throw new AppError('forbidden', 'Only the CEO can give the CEO role.');
    if (managerId && !(await this.repo.find(managerId))) throw new AppError('invalid', 'Manager not found.');
  }

  private phoneColumns(phone?: string) {
    if (!phone) return {};
    const key = this.config.get('PII_KEY', { infer: true });
    return { phoneEnc: encrypt(key, phone), phoneBidx: blindIndex(key, phone.replaceAll(' ', '')) };
  }

  async invite(me: SessionUser, input: z.output<typeof inviteSchema>) {
    await this.assertMember(me, input, input.managerId);
    const id = uuidv7();
    const values = {
      name: input.name,
      email: input.email,
      ...this.phoneColumns(input.phone),
      role: input.role,
      departmentId: (DEPARTMENT_ROLES.includes(input.role) ? input.department : null) as UserRow['departmentId'],
      title: ROLE_LABELS[input.role],
      managerId: input.managerId ?? null,
      approvalLimit: input.approvalLimit == null ? null : BigInt(input.approvalLimit),
      accessEndsAt: input.role === 'auditor' ? input.accessEndsAt : null,
      invitedAt: this.clock.now(),
      revokedAt: null,
    };
    // A revoked invite keeps its row (and the email): inviting again reuses it.
    const revoked = await this.repo.findByEmail(input.email);
    const user = revoked?.revokedAt
      ? (await this.repo.update(revoked.id, values))!
      : await this.repo.insert({
          ...values,
          id,
          companyId: me.companyId,
          createdBy: me.userId,
          slug: `${input.name.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '')}-${id.slice(-6)}`,
        });
    await this.audit.record({ action: 'create', entity: 'user', entityId: user.id, after: { email: user.email, role: user.role } });
    await this.links.send('invite', user.id, user.email);
    return this.view(user);
  }

  private async guardChange(me: SessionUser, target: UserRow, next: { role?: RoleSlug; status?: 'active' | 'suspended' }) {
    if (target.role === 'ceo' && me.role !== 'ceo') throw new AppError('forbidden', 'Only the CEO can change a CEO account.');
    const all = (await this.repo.lockAll()).map((u) => ({
      id: u.id,
      role: u.role,
      department: u.departmentId as PermissionUser['department'],
      status: u.status,
      accessEndsAt: u.accessEndsAt ?? undefined,
    }));
    const error = userChangeError(all, me.userId, target.id, next, this.clock.today(), await this.repo.savedGrants());
    if (error) throw new AppError('forbidden', error);
  }

  async update(me: SessionUser, id: string, input: z.output<typeof updateUserSchema>, version?: number) {
    const target = await this.row(id);
    if (id === me.userId && input.approvalLimit !== undefined) throw new AppError('forbidden', "You can't change your own approval limit.");
    const role = input.role ?? (target.role as RoleSlug);
    const department = input.department ?? target.departmentId;
    const accessEndsAt = input.accessEndsAt === undefined ? target.accessEndsAt : input.accessEndsAt;
    await this.assertMember(me, { role, department, accessEndsAt }, input.managerId);
    await this.guardChange(me, target, { role });
    const updated = await this.repo.update(
      id,
      {
        role,
        departmentId: (DEPARTMENT_ROLES.includes(role) ? department : null) as UserRow['departmentId'],
        accessEndsAt: role === 'auditor' ? accessEndsAt : null,
        ...(role !== target.role && { title: ROLE_LABELS[role] }),
        ...(input.managerId !== undefined && { managerId: input.managerId }),
        ...(input.approvalLimit !== undefined && { approvalLimit: input.approvalLimit === null ? null : BigInt(input.approvalLimit) }),
      },
      version,
    );
    if (!updated) throw new AppError('conflict', 'Someone else changed this user. Reload and try again.');
    await this.audit.record({
      action: role === target.role ? 'update' : 'permission-change',
      entity: 'user',
      entityId: id,
      before: { role: target.role, department: target.departmentId, approvalLimit: target.approvalLimit ?? approvalLimit(target.role as RoleSlug) },
      after: { role: updated.role, department: updated.departmentId, approvalLimit: updated.approvalLimit ?? approvalLimit(role) },
    });
    return this.view(updated);
  }

  async setStatus(me: SessionUser, id: string, status: 'active' | 'suspended') {
    const target = await this.row(id);
    if (target.status === 'invited') throw new AppError('conflict', `${target.name} has not joined yet. Revoke the invite instead.`);
    await this.guardChange(me, target, { status });
    await this.repo.update(id, { status });
    if (status === 'suspended') await this.sessions.revokeAll(id);
    await this.audit.record({ action: 'update', entity: 'user', entityId: id, before: { status: target.status }, after: { status } });
    return { previous: target.status };
  }

  private async pendingInvite(id: string, revoked = false) {
    const user = await this.repo.find(id);
    if (!user || !!user.revokedAt !== revoked) throw new AppError('not-found', 'Invite not found.');
    if (user.status !== 'invited') throw new AppError('conflict', `${user.name} has already joined.`);
    return user;
  }

  async resendInvite(id: string) {
    const user = await this.pendingInvite(id);
    const updated = (await this.repo.update(id, { invitedAt: this.clock.now() }))!;
    await this.links.send('invite', id, user.email);
    await this.audit.record({ action: 'update', entity: 'user', entityId: id, reason: 'Invite resent' });
    return this.view(updated);
  }

  async revokeInvite(id: string) {
    await this.pendingInvite(id);
    await this.repo.update(id, { revokedAt: this.clock.now() });
    await this.links.revoke('invite', id);
    await this.audit.record({ action: 'delete', entity: 'user', entityId: id, reason: 'Invite revoked' });
  }

  async restoreInvite(id: string) {
    const user = await this.pendingInvite(id, true);
    const updated = (await this.repo.update(id, { revokedAt: null, invitedAt: this.clock.now() }))!;
    await this.links.send('invite', id, user.email);
    await this.audit.record({ action: 'update', entity: 'user', entityId: id, reason: 'Invite restored' });
    return this.view(updated);
  }
}
