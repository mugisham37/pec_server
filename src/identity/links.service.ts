import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Mailer } from '@nestjs/mail';
import type { Redis } from 'ioredis';
import { CommsService } from '../comms/comms.service.js';
import type { Env } from '../config/env.js';
import { CompanyContext } from '../shared/tenancy.js';
import { REDIS } from '../shared/redis.module.js';
import { randomToken, sha256 } from '../shared/auth/secrets.js';

const TTL = { invite: 7 * 24 * 3600, reset: 30 * 60 };
export type LinkKind = keyof typeof TTL;

/**
 * Single-use invite and reset links. Only the token's hash is stored, one live link per
 * subject (`<userId>` or `p:<platformUserId>`); a new one replaces the old.
 * shortcut: kept in Redis, so a flush voids pending links (resend them).
 */
@Injectable()
export class LinksService {
  constructor(
    @Inject(REDIS) private readonly redis: Redis,
    private readonly config: ConfigService<Env, true>,
    private readonly mailer: Mailer,
    private readonly comms: CommsService,
  ) {}

  /** `companyId` records a signed-out message (password reset) under the user's company. */
  async send(kind: LinkKind, subject: string, to: string, companyId?: string): Promise<void> {
    if (companyId && !CompanyContext.get()) return CompanyContext.run({ companyId }, () => this.send(kind, subject, to));
    await this.revoke(kind, subject);
    const token = randomToken();
    const hash = sha256(token);
    await this.redis.multi().set(`link:${kind}:${hash}`, subject, 'EX', TTL[kind]).set(`link:${kind}:of:${subject}`, hash, 'EX', TTL[kind]).exec();
    const path = kind === 'invite' ? `invite/${token}` : `reset-password/${token}`;
    const subjectLine = kind === 'invite' ? 'Your PEC invite' : 'Reset your PEC password';
    const link = `${this.config.get('APP_ORIGIN', { infer: true })}/${path}`;
    // Platform users have no company to record the message under.
    if (!CompanyContext.get()) return void (await this.mailer.send({ to, subject: subjectLine, text: link }));
    await this.comms.send('account.invite', { email: to }, { link }, undefined, { channels: ['email'], subject: subjectLine, text: link });
  }

  peek(kind: LinkKind, token: string) {
    return this.redis.get(`link:${kind}:${sha256(token)}`);
  }

  /** Atomic: of two uses, one gets the subject. */
  take(kind: LinkKind, token: string) {
    return this.redis.getdel(`link:${kind}:${sha256(token)}`);
  }

  async revoke(kind: LinkKind, subject: string) {
    const hash = await this.redis.getdel(`link:${kind}:of:${subject}`);
    if (hash) await this.redis.del(`link:${kind}:${hash}`);
  }
}
