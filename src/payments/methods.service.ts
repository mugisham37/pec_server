import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, inArray, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { parties } from '../database/schema/parties.js';
import { paymentMethods } from '../database/schema/payments.js';
import { TxService } from '../database/tx.service.js';
import { normalizePhone } from '../parties/identity.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { decrypt, encrypt } from '../shared/auth/secrets.js';
import { AppError } from '../shared/errors.js';
import { CompanyContext } from '../shared/tenancy.js';
import type * as s from './payments.schemas.js';

const view = ({ id, partyId, kind, label, last4, bank, isDefault }: typeof paymentMethods.$inferSelect) => ({ id, partyId, kind, label, last4, bank, isDefault });

/** Saved ways to pay and be paid, per party. Numbers and tokens never leave the server again. */
@Injectable()
export class PaymentMethodsService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }

  private rows(tx: Tx, partyIds: string[]) {
    return tx.select().from(paymentMethods).where(inArray(paymentMethods.partyId, partyIds)).orderBy(desc(paymentMethods.isDefault), desc(paymentMethods.id));
  }

  list(partyId: string) {
    return this.tx.withTx(async (tx) => ({ items: (await this.rows(tx, [partyId])).map(view) }));
  }

  /** The people a payee may be: the party the record names, else active parties with exactly that name. */
  forPayee(payee: { partyId?: string | null; name?: string }) {
    return this.tx.withTx(async (tx) => {
      const found = await tx
        .select({ id: parties.id, name: parties.name })
        .from(parties)
        .where(and(eq(parties.status, 'active'), payee.partyId ? eq(parties.id, payee.partyId) : sql`lower(${parties.name}) = lower(${payee.name ?? ''})`))
        .limit(5);
      const methods = found.length ? await this.rows(tx, found.map((p) => p.id)) : [];
      return { items: methods.filter((m) => m.kind !== 'card').map((m) => ({ ...view(m), partyName: found.find((p) => p.id === m.partyId)!.name })) };
    });
  }

  async add(partyId: string, input: z.output<typeof s.methodBody>) {
    const value = input.kind === 'bank' ? input.number.replace(/\s/g, '') : normalizePhone(input.number);
    if (!value) throw new AppError('invalid', 'Enter a valid phone number.');
    if (input.kind === 'bank' && !input.bank) throw new AppError('invalid', 'Name the bank.');
    return this.save(partyId, { kind: input.kind, label: input.label, bank: input.bank ?? null, value, isDefault: input.isDefault });
  }

  /** Also used for the card token a provider returns after a payment the payer asked to keep. */
  save(partyId: string, m: { kind: 'momo' | 'airtel' | 'bank' | 'card'; label?: string; bank?: string | null; value: string; last4?: string; isDefault?: boolean }) {
    return this.tx.withTx(async (tx) => {
      const [party] = await tx.select({ name: parties.name }).from(parties).where(and(eq(parties.id, partyId), eq(parties.status, 'active')));
      if (!party) throw new AppError('not-found', 'Person not found.');
      const existing = await this.rows(tx, [partyId]);
      const same = existing.find((r) => r.kind === m.kind && decrypt(this.key, r.secret) === m.value);
      if (same) return view(same);
      if (existing.length >= 10) throw new AppError('conflict', 'Remove a saved method first (10 at most).');
      const isDefault = m.isDefault || !existing.length;
      if (isDefault) await tx.update(paymentMethods).set({ isDefault: false }).where(eq(paymentMethods.partyId, partyId));
      const { companyId, userId } = CompanyContext.require();
      const [row] = await tx
        .insert(paymentMethods)
        .values({ companyId, createdBy: userId, partyId, kind: m.kind, label: m.label ?? '', bank: m.bank ?? null, secret: encrypt(this.key, m.value), last4: m.last4 ?? m.value.slice(-4), isDefault })
        .returning();
      await this.audit.record({ action: 'create', entity: 'party', entityId: partyId, entityRef: party.name, summary: `Saved a ${m.kind} payment method ending ${row!.last4}`, module: 'parties' });
      return view(row!);
    });
  }

  remove(partyId: string, methodId: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.delete(paymentMethods).where(and(eq(paymentMethods.id, methodId), eq(paymentMethods.partyId, partyId))).returning();
      if (!row) throw new AppError('not-found', 'Payment method not found.');
      await this.audit.record({ action: 'delete', entity: 'party', entityId: partyId, summary: `Removed a ${row.kind} payment method ending ${row.last4}`, module: 'parties' });
    });
  }

  /** The number or account behind a saved method. `partyId` limits it to that party's own. */
  resolve(methodId: string, partyId?: string) {
    return this.tx.withTx(async (tx) => {
      const [m] = await tx.select().from(paymentMethods).where(and(eq(paymentMethods.id, methodId), partyId ? eq(paymentMethods.partyId, partyId) : undefined));
      if (!m) throw new AppError('not-found', 'Payment method not found.');
      return { ...view(m), value: decrypt(this.key, m.secret) };
    });
  }
}
