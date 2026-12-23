import { randomInt } from 'node:crypto';
import { Inject, Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, eq, isNull } from 'drizzle-orm';
import type { Redis } from 'ioredis';
import type { z } from 'zod';
import { CommsService, type Recipient } from '../comms/comms.service.js';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { users } from '../database/schema/identity.js';
import { documents } from '../database/schema/records.js';
import { signatures } from '../database/schema/templates.js';
import { TxService } from '../database/tx.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { decrypt, sha256 } from '../shared/auth/secrets.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { REDIS } from '../shared/redis.module.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { signatureHash } from './templates.rules.js';
import type * as s from './templates.schemas.js';
import { sha256Of } from './templates.service.js';

/** Who is signing: a staff user, or a party signed in to their account (with their contacts, for the code). */
export type Signer = { userId: string } | ({ partyId: string } & Pick<Recipient, 'phone' | 'email'>);
const OTP_MINUTES = 10;

@Injectable()
export class SignaturesService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly comms: CommsService,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
    @Inject(REDIS) private readonly redis: Redis,
  ) {}

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }

  /** Locks the file, so what people are asked to sign can't be replaced. */
  request(user: SessionUser, body: z.output<typeof s.requestSchema>) {
    return this.tx.withTx(async (tx) => {
      const [document] = await tx.update(documents).set({ locked: true }).where(and(eq(documents.id, body.documentId), isNull(documents.deletedAt))).returning();
      if (!document) throw new AppError('not-found', 'File not found.');
      const { companyId } = CompanyContext.require();
      const rows = await tx
        .insert(signatures)
        .values(body.signers.map((x) => ({ companyId, createdBy: user.userId, documentId: document.id, signerUserId: x.userId, signerPartyId: x.partyId, signerName: x.name })))
        .returning({ id: signatures.id });
      await this.audit.record({ action: 'update', entity: 'document', entityId: document.id, entityRef: document.name, summary: `Asked ${body.signers.map((x) => x.name).join(', ')} to sign` });
      return { ids: rows.map((r) => r.id) };
    });
  }

  /** Signatures of a document, each with whether its row and the file are still what was signed. */
  async list(documentId: string) {
    const { rows, storageKey } = await this.tx.withTx(async (tx) => {
      const [document] = await tx.select({ storageKey: documents.storageKey }).from(documents).where(eq(documents.id, documentId));
      if (!document) throw new AppError('not-found', 'File not found.');
      return { rows: await tx.select().from(signatures).where(eq(signatures.documentId, documentId)).orderBy(asc(signatures.id)), storageKey: document.storageKey };
    });
    const fileHash = rows.some((r) => r.signedAt) ? sha256Of(await this.storage.read(storageKey)) : undefined;
    return {
      items: rows.map(({ hash, imageKey, companyId: _, ...r }) => ({
        ...r,
        hasImage: !!imageKey,
        intact: r.signedAt ? hash === signatureHash(this.key, { ...r, imageKey }) && r.documentHash === fileHash : null,
      })),
    };
  }

  /** What a party has been asked to sign or has signed. */
  forParty(partyId: string) {
    return this.tx.withTx(async (tx) => ({
      items: await tx
        .select({ id: signatures.id, documentId: signatures.documentId, name: documents.name, signedAt: signatures.signedAt, createdAt: signatures.createdAt })
        .from(signatures)
        .innerJoin(documents, eq(documents.id, signatures.documentId))
        .where(eq(signatures.signerPartyId, partyId))
        .orderBy(asc(signatures.id)),
    }));
  }

  private async mine(tx: Tx, id: string, signer: Signer) {
    const [row] = await tx.select().from(signatures).where(eq(signatures.id, id)).for('update');
    // Someone else's request looks like none, so ids can't be probed.
    if (!row || ('userId' in signer ? row.signerUserId !== signer.userId : row.signerPartyId !== signer.partyId)) throw new AppError('not-found', 'Signature request not found.');
    if (row.signedAt) throw new AppError('conflict', 'Already signed.');
    return row;
  }

  /** The file a signer is about to sign. */
  async download(id: string, signer: Signer) {
    const doc = await this.tx.withTx(async (tx) => {
      const [row] = await tx
        .select({ storageKey: documents.storageKey, name: documents.name, userId: signatures.signerUserId, partyId: signatures.signerPartyId })
        .from(signatures)
        .innerJoin(documents, eq(documents.id, signatures.documentId))
        .where(eq(signatures.id, id));
      if (!row || ('userId' in signer ? row.userId !== signer.userId : row.partyId !== signer.partyId)) throw new AppError('not-found', 'Signature request not found.');
      return row;
    });
    return { url: await this.storage.presignDownload(doc.storageKey, doc.name) };
  }

  async sendCode(id: string, signer: Signer) {
    const code = String(randomInt(1_000_000)).padStart(6, '0');
    await this.tx.withTx(async (tx) => {
      await this.mine(tx, id, signer);
      let to: Recipient = signer;
      if ('userId' in signer) {
        const [u] = await tx.select({ email: users.email, phone: users.phoneEnc }).from(users).where(eq(users.id, signer.userId));
        to = { userId: signer.userId, email: u?.email, phone: u?.phone && decrypt(this.key, u.phone) };
      }
      const sent = await this.comms.send('otp.code', to, { code, minutes: OTP_MINUTES }, { type: 'signature', id }, { channels: to.phone ? ['sms'] : to.email ? ['email'] : ['sms', 'email'] });
      if (!sent.length) throw new AppError('invalid', 'No phone or email to send a code to.');
    });
    await this.redis.multi().set(`sign:${id}`, sha256(code), 'EX', OTP_MINUTES * 60).del(`sign:${id}:tries`).exec();
    return { sent: true };
  }

  private async checkCode(id: string, code: string) {
    const tries = await this.redis.incr(`sign:${id}:tries`);
    await this.redis.expire(`sign:${id}:tries`, OTP_MINUTES * 60);
    if (tries > 5) throw new AppError('forbidden', 'Too many tries. Ask for a new code.');
    if ((await this.redis.get(`sign:${id}`)) !== sha256(code)) throw new AppError('invalid', 'That code is wrong or has expired.');
    await this.redis.del(`sign:${id}`);
  }

  async sign(id: string, signer: Signer, input: z.output<typeof s.signSchema>, ip: string | undefined) {
    // Storage and Redis stay outside the transaction.
    const storageKey = await this.tx.withTx(async (tx) => {
      const row = await this.mine(tx, id, signer);
      const [d] = await tx.select({ storageKey: documents.storageKey }).from(documents).where(eq(documents.id, row.documentId));
      return d!.storageKey;
    });
    if (input.method === 'otp') await this.checkCode(id, input.code);
    const documentHash = sha256Of(await this.storage.read(storageKey));
    const image = input.method === 'drawn' ? await this.storage.put(Buffer.from(input.image.split(',')[1]!, 'base64'), 'image/png') : undefined;
    return this.tx.withTx(async (tx) => {
      const row = await this.mine(tx, id, signer);
      const signed = {
        ...row,
        signerName: input.method === 'typed' ? input.name : row.signerName,
        method: input.method,
        signedAt: this.clock.now(),
        ip: ip ?? null,
        documentHash,
        imageKey: image?.storageKey ?? null,
      };
      const { signerName, method, signedAt, imageKey } = signed;
      await tx
        .update(signatures)
        .set({ signerName, method, signedAt, ip: signed.ip, documentHash, imageKey, hash: signatureHash(this.key, signed), version: row.version + 1 })
        .where(eq(signatures.id, id));
      await this.audit.record({ action: 'update', entity: 'document', entityId: row.documentId, summary: `${signerName} signed (${method})`, ip });
      return { id, signedAt };
    });
  }
}
