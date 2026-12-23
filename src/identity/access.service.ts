import { Inject, Injectable } from '@nestjs/common';
import { and, desc, eq } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import { accessRequests, users } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { MODULE_LABELS, moduleDepartment, moduleOwnerRole, type Module } from '../domain/permissions.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { NotifyService } from '../shared/notify/notify.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { REDIS } from '../shared/redis.module.js';

@Injectable()
export class AccessService {
  constructor(
    private readonly tx: TxService,
    @Inject(REDIS) private readonly redis: Redis,
    private readonly audit: AuditService,
    private readonly notify: NotifyService,
  ) {}

  /** The active holder of the module's owner role (same department for operating modules). */
  async owner(module: Module) {
    const department = moduleDepartment(module);
    const [owner] = await this.tx.withTx((tx) =>
      tx
        .select({ id: users.id, name: users.name, email: users.email, role: users.role })
        .from(users)
        .where(and(eq(users.role, moduleOwnerRole(module)), eq(users.status, 'active'), department ? eq(users.departmentId, department) : undefined))
        .limit(1),
    );
    if (!owner) throw new AppError('not-found', 'No one can grant this right now. Ask your system admin.');
    return owner;
  }

  async latest(me: SessionUser, module: Module) {
    const [row] = await this.tx.withTx((tx) =>
      tx
        .select({ at: accessRequests.createdAt, status: accessRequests.status })
        .from(accessRequests)
        .where(and(eq(accessRequests.userId, me.userId), eq(accessRequests.module, module)))
        .orderBy(desc(accessRequests.createdAt))
        .limit(1),
    );
    return { request: row ?? null };
  }

  async request(me: SessionUser, module: Module, message: string) {
    const owner = await this.owner(module);
    const once = await this.redis.set(`access:${me.userId}:${module}`, '1', 'EX', 3600, 'NX');
    if (!once) throw new AppError('conflict', 'You already asked in the last hour.');
    await this.tx.withTx(async (tx) => {
      const [asker] = await tx.select({ name: users.name, slug: users.slug }).from(users).where(eq(users.id, me.userId));
      const [row] = await tx.insert(accessRequests).values({ companyId: me.companyId, userId: me.userId, module, message }).returning({ id: accessRequests.id });
      await this.notify.notify(tx, {
        userIds: [owner.id],
        type: 'system',
        module: moduleDepartment(module) ?? (module === 'users' || module === 'audit-log' || module.startsWith('settings') ? 'admin' : 'finance'),
        title: `${asker.name} asked for access to ${MODULE_LABELS[module]}`,
        body: message,
        href: `/settings/users?edit=${asker.slug}&module=${module}`,
      });
      await this.audit.record({ action: 'create', entity: 'access-request', entityId: row.id });
    });
  }
}
