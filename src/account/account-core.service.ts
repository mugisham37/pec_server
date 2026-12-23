import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, inArray, isNull, lt, ne, notInArray } from 'drizzle-orm';
import { z } from 'zod';
import { SENSITIVE } from '../comms/comms.rules.js';
import type { Env } from '../config/env.js';
import { messages } from '../database/schema/comms.js';
import { consents, parties, partyAddresses, partyContacts } from '../database/schema/parties.js';
import { paymentIntents } from '../database/schema/payments.js';
import { documents } from '../database/schema/records.js';
import { signatures } from '../database/schema/templates.js';
import { supportTickets, workItems } from '../database/schema/work.js';
import { TxService } from '../database/tx.service.js';
import { AccountContext, partyScope } from '../parties/account/account.context.js';
import { normalizeEmail, normalizePhone, sealContact } from '../parties/identity.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { decrypt } from '../shared/auth/secrets.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { decodeCursor, toPage } from '../shared/pagination.js';
import { SearchService } from '../shared/search/search.service.js';
import type { profileBody } from './account.schemas.js';
import { AccountSummaryRegistry } from './summary.js';

/** Title of the extra phone numbers a person added about themselves. */
const OWN_PHONE = 'own-phone';
import { toRegisters } from '../parties/registers.js';

@Injectable()
export class AccountCoreService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly search: SearchService,
    private readonly config: ConfigService<Env, true>,
    private readonly registry: AccountSummaryRegistry,
  ) {}

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }

  onModuleInit() {
    this.registry.register({ key: 'payments', urgent: (id) => this.duePayments(id) });
    this.registry.register({ key: 'documents', urgent: (id) => this.toSign(id) });
    this.registry.register({ key: 'support', urgent: (id) => this.toRate(id) });
  }

  private duePayments(partyId: string) {
    return this.tx.withTx(async (tx) => {
      const since = new Date(this.clock.now().getTime() - 30 * 86_400_000);
      const rows = await tx.select().from(paymentIntents).where(and(eq(paymentIntents.partyId, partyId), eq(paymentIntents.direction, 'in'), inArray(paymentIntents.status, ['created', 'pending', 'failed']))).orderBy(desc(paymentIntents.id)).limit(3);
      return rows
        .filter((r) => r.createdAt > since)
        .map((r) => ({ title: `${r.status === 'failed' ? 'Payment failed' : 'Payment waiting'}: ${r.metadata.label ?? 'PEC'}`, detail: `${r.amount.toLocaleString('en-US')} RWF`, href: `/account/payments/${r.id}`, priority: 0 as const }));
    });
  }

  private toSign(partyId: string) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select({ id: signatures.id, name: documents.name }).from(signatures).innerJoin(documents, eq(documents.id, signatures.documentId)).where(and(eq(signatures.signerPartyId, partyId), isNull(signatures.signedAt))).limit(3);
      return rows.map((r) => ({ title: `Sign: ${r.name}`, href: `/account/documents/${r.id}`, priority: 1 as const }));
    });
  }

  private toRate(partyId: string) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select({ id: supportTickets.id, subject: supportTickets.subject })
        .from(supportTickets)
        .innerJoin(workItems, eq(workItems.id, supportTickets.workItemId))
        .where(and(eq(supportTickets.partyId, partyId), eq(workItems.status, 'done'), isNull(supportTickets.ratedAt)))
        .limit(2);
      return rows.map((r) => ({ title: `How did we do? ${r.subject}`, href: `/account/support/${r.id}`, priority: 2 as const }));
    });
  }

  async urgent() {
    return { items: await this.registry.urgent(AccountContext.require().partyId) };
  }

  profile() {
    return this.tx.withTx(async (tx) => {
      const [p] = await tx.select().from(parties).where(partyScope(parties.id));
      const open = (v: string | null) => (v ? decrypt(this.key, v) : null);
      const phones = await tx.select().from(partyContacts).where(and(partyScope(partyContacts.partyId), eq(partyContacts.title, OWN_PHONE)));
      return {
        id: p!.id,
        name: p!.name,
        phone: open(p!.phoneEnc),
        email: open(p!.emailEnc),
        language: p!.language,
        otherPhones: phones.map((c) => open(c.phoneEnc)).filter((v) => !!v),
        consents: await tx.select({ channel: consents.channel, purpose: consents.purpose, granted: consents.granted, at: consents.at }).from(consents).where(partyScope(consents.partyId)),
        addresses: await tx.select({ id: partyAddresses.id, label: partyAddresses.label, line: partyAddresses.line }).from(partyAddresses).where(partyScope(partyAddresses.partyId)),
      };
    });
  }

  async updateProfile(body: z.output<typeof profileBody>) {
    const { partyId, companyId } = AccountContext.require();
    for (const phone of body.otherPhones ?? []) if (!normalizePhone(phone)) throw new AppError('invalid', 'Enter a valid phone number.');
    if (body.email && !normalizeEmail(body.email)) throw new AppError('invalid', 'Enter a valid email address.');
    await this.tx.withTx(async (tx) => {
      const sealed = sealContact(this.key, { email: body.email });
      // The email also signs people in, so one already on another record is refused.
      if (sealed.emailBidx) {
        const [taken] = await tx.select({ id: parties.id }).from(parties).where(and(ne(parties.id, partyId), eq(parties.emailBidx, sealed.emailBidx), eq(parties.status, 'active'))).limit(1);
        if (taken) throw new AppError('conflict', 'That email is already in use. Contact support.');
      }
      const [p] = await tx.select().from(parties).where(partyScope(parties.id)).for('update');
      const [row] = await tx
        .update(parties)
        .set({ name: body.name, language: body.language, ...(body.email === null ? { emailEnc: null, emailBidx: null } : sealed), version: p!.version + 1 })
        .where(partyScope(parties.id))
        .returning();
      if (body.otherPhones) {
        await tx.delete(partyContacts).where(and(partyScope(partyContacts.partyId), eq(partyContacts.title, OWN_PHONE)));
        if (body.otherPhones.length) await tx.insert(partyContacts).values(body.otherPhones.map((phone) => ({ companyId, partyId, name: body.name, title: OWN_PHONE, ...sealContact(this.key, { phone }) })));
      }
      for (const [channel, granted] of Object.entries(body.consents ?? {})) {
        if (granted === undefined) continue;
        const set = { granted, at: this.clock.now(), source: 'account' };
        await tx
          .insert(consents)
          .values({ companyId, partyId, channel: channel as 'sms', purpose: 'marketing', ...set })
          .onConflictDoUpdate({ target: [consents.partyId, consents.channel, consents.purpose], set });
      }
      await toRegisters(tx, this.key, row!);
      await this.search.index(tx, { entityType: 'party', entityId: partyId, title: row!.name, href: `/people/${partyId}`, module: 'parties' });
      await this.audit.record({ action: 'update', entity: 'party', entityId: partyId, entityRef: row!.name, summary: `${row!.name} updated their profile`, module: 'parties' });
    });
    return this.profile();
  }

  private view = (m: typeof messages.$inferSelect) => ({ id: m.id, subject: m.subject || m.eventKey, channel: m.channel, body: decrypt(this.key, m.body), date: m.createdAt });

  private mine() {
    return and(partyScope(messages.partyId), notInArray(messages.eventKey, [...SENSITIVE]));
  }

  messages(q: { cursor?: string; limit: number }) {
    const before = q.cursor ? decodeCursor(q.cursor, z.uuid()) : undefined;
    return this.tx.withTx(async (tx) => {
      const rows = await tx.select().from(messages).where(and(this.mine(), before ? lt(messages.id, before) : undefined)).orderBy(desc(messages.id)).limit(q.limit + 1);
      const page = toPage(rows, q.limit, (m) => m.id);
      return { ...page, items: page.items.map(this.view) };
    });
  }

  message(id: string) {
    return this.tx.withTx(async (tx) => {
      const [m] = await tx.select().from(messages).where(and(this.mine(), eq(messages.id, id)));
      if (!m) throw new AppError('not-found', 'Message not found.');
      return this.view(m);
    });
  }
}
