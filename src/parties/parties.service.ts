import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, eq, exists, ilike, inArray, isNull, or, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import {
  consents, customers, dataRequests, documentLinks, documents, landlords, leases, messages, orders, otpCodes, partyPasskeys, paymentMethods, payouts, purchaseOrders, signatures, parties, partyAccounts, partyAddresses, partyContacts, partyRoles, partySessions, suppliers, tenants, tickets, ticketSales,
} from '../database/schema/index.js';
import { keyset, like } from '../real-estate/keyset.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { blindIndex, decrypt, encrypt } from '../shared/auth/secrets.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { SearchService } from '../shared/search/search.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { duplicateGroups, normalizeEmail, normalizePhone, sealContact } from './identity.js';
import type { PartyRole } from './link.js';
import type * as s from './parties.schemas.js';

type Party = typeof parties.$inferSelect;
type Lists = Pick<z.output<typeof s.updatePartyBody>, 'contacts' | 'addresses' | 'consents'>;

/** Tables of this module, handled explicitly by merge, export and anonymise. */
const OWN = ['party_roles', 'party_contacts', 'party_addresses', 'consents', 'party_accounts', 'party_sessions', 'otp_codes'];

@Injectable()
export class PartyRecordsService {
  constructor(
    private readonly tx: TxService,
    private readonly config: ConfigService<Env, true>,
    private readonly clock: Clock,
    private readonly audit: AuditService,
    private readonly search: SearchService,
  ) {}

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }
  private open = (v: string | null) => (v ? decrypt(this.key, v) : null);

  private view(p: Party) {
    const { companyId: _, phoneEnc, phoneBidx: _p, emailEnc, emailBidx: _e, nationalIdEnc, nationalIdBidx: _n, ...rest } = p;
    return { ...rest, phone: this.open(phoneEnc), email: this.open(emailEnc), hasNationalId: !!nationalIdEnc };
  }

  private record(p: Pick<Party, 'id' | 'name'>, action: 'create' | 'update' | 'delete' | 'export', summary: string, extra: { reason?: string; before?: Record<string, unknown> } = {}) {
    return this.audit.record({ action, entity: 'party', entityId: p.id, entityRef: p.name, summary, module: 'parties', ...extra });
  }

  private async load(tx: Tx, id: string, lock = false) {
    const q = tx.select().from(parties).where(eq(parties.id, id));
    const [p] = await (lock ? q.for('update') : q);
    if (!p) throw new AppError('not-found', 'Person not found.');
    return p;
  }

  private async active(tx: Tx, id: string) {
    const p = await this.load(tx, id, true);
    if (p.status !== 'active') throw new AppError('conflict', 'This record is no longer active.');
    return p;
  }

  private index(tx: Tx, p: Party) {
    return this.search.index(tx, { entityType: 'party', entityId: p.id, title: p.name, href: `/people/${p.id}`, module: 'parties' });
  }

  list(q: z.output<typeof s.partiesQuery>) {
    const phone = q.q ? normalizePhone(q.q) : null;
    const email = q.q ? normalizeEmail(q.q) : null;
    return this.tx.withTx(async (tx) => {
      const where = and(
        eq(parties.status, 'active'),
        q.role ? exists(tx.select({ id: partyRoles.id }).from(partyRoles).where(and(eq(partyRoles.partyId, parties.id), eq(partyRoles.role, q.role), eq(partyRoles.status, 'active')))) : undefined,
        q.q
          ? or(
              ilike(parties.name, like(q.q)),
              ilike(parties.tin, like(q.q)),
              // Encrypted: only a full phone number or email address matches.
              phone ? eq(parties.phoneBidx, blindIndex(this.key, phone)) : undefined,
              email ? eq(parties.emailBidx, blindIndex(this.key, email)) : undefined,
            )
          : undefined,
      );
      const k = keyset(q, { name: parties.name, createdAt: parties.createdAt }, 'name', parties.id);
      const rows = await tx.select({ row: parties, id: parties.id, key: k.key }).from(parties).where(and(where, k.after)).orderBy(...k.orderBy).limit(q.limit + 1);
      const page = k.page(rows, q.limit);
      const roles = page.items.length ? await tx.select().from(partyRoles).where(and(inArray(partyRoles.partyId, page.items.map((r) => r.id)), eq(partyRoles.status, 'active'))) : [];
      const total = q.cursor ? undefined : (await tx.select({ n: sql<number>`count(*)`.mapWith(Number) }).from(parties).where(where))[0]!.n;
      return { nextCursor: page.nextCursor, total, items: page.items.map(({ row }) => ({ ...this.view(row), roles: roles.filter((r) => r.partyId === row.id).map((r) => r.role) })) };
    });
  }

  private async detail(tx: Tx, id: string) {
    const p = await this.load(tx, id);
    const contacts = await tx.select().from(partyContacts).where(eq(partyContacts.partyId, id));
    const [account] = await tx.select({ status: partyAccounts.status, invitedAt: partyAccounts.invitedAt, lastSignInAt: partyAccounts.lastSignInAt }).from(partyAccounts).where(eq(partyAccounts.partyId, id));
    return {
      ...this.view(p),
      roles: await tx.select({ role: partyRoles.role, status: partyRoles.status, details: partyRoles.details }).from(partyRoles).where(eq(partyRoles.partyId, id)),
      contacts: contacts.map((c) => ({ id: c.id, name: c.name, title: c.title, phone: this.open(c.phoneEnc), email: this.open(c.emailEnc) })),
      addresses: await tx.select().from(partyAddresses).where(eq(partyAddresses.partyId, id)),
      consents: await tx.select({ channel: consents.channel, purpose: consents.purpose, granted: consents.granted, at: consents.at, source: consents.source }).from(consents).where(eq(consents.partyId, id)),
      account: account ?? null,
    };
  }

  get(id: string) {
    return this.tx.withTx((tx) => this.detail(tx, id));
  }

  private async saveLists(tx: Tx, partyId: string, input: Lists) {
    const { companyId, userId } = CompanyContext.require();
    const own = { companyId, createdBy: userId, partyId };
    if (input.contacts) {
      await tx.delete(partyContacts).where(eq(partyContacts.partyId, partyId));
      if (input.contacts.length) await tx.insert(partyContacts).values(input.contacts.map(({ name, title, ...c }) => ({ ...own, name, title, ...sealContact(this.key, c) })));
    }
    if (input.addresses) {
      await tx.delete(partyAddresses).where(eq(partyAddresses.partyId, partyId));
      if (input.addresses.length) await tx.insert(partyAddresses).values(input.addresses.map((a) => ({ ...own, ...a })));
    }
    for (const c of input.consents ?? []) {
      const set = { granted: c.granted, at: this.clock.now(), source: 'staff' };
      await tx.insert(consents).values({ ...own, channel: c.channel, purpose: c.purpose, ...set }).onConflictDoUpdate({ target: [consents.partyId, consents.channel, consents.purpose], set });
    }
  }

  private check(input: { phone?: string | null; email?: string | null }) {
    if (input.phone && !normalizePhone(input.phone)) throw new AppError('invalid', 'Enter a valid phone number.');
  }

  /** Creates even when it looks like a duplicate; the response lists the look-alikes so staff can merge. */
  create(input: z.output<typeof s.createPartyBody>) {
    this.check(input);
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const { roles, contacts, addresses, consents: given, phone, email, nationalId, ...fields } = input;
      const sealed = sealContact(this.key, { phone, email, nationalId });
      const same = [sealed.phoneBidx && eq(parties.phoneBidx, sealed.phoneBidx), sealed.emailBidx && eq(parties.emailBidx, sealed.emailBidx), fields.tin && eq(parties.tin, fields.tin)].filter((x) => !!x);
      const lookalikes = same.length ? await tx.select({ id: parties.id, name: parties.name }).from(parties).where(and(eq(parties.status, 'active'), or(...same))).limit(5) : [];
      const [p] = await tx.insert(parties).values({ companyId, createdBy: userId, ...fields, ...sealed }).returning();
      await tx.insert(partyRoles).values([...new Set(roles)].map((role) => ({ companyId, createdBy: userId, partyId: p!.id, role })));
      await this.saveLists(tx, p!.id, { contacts, addresses, consents: given });
      await this.index(tx, p!);
      await this.record(p!, 'create', `Added ${p!.name}`);
      return { ...(await this.detail(tx, p!.id)), duplicates: lookalikes };
    });
  }

  update(id: string, input: z.output<typeof s.updatePartyBody>, version: number | undefined) {
    this.check(input);
    if (!version) throw new AppError('invalid', 'Send If-Match with the record version.');
    return this.tx.withTx(async (tx) => {
      const before = await this.active(tx, id);
      if (before.version !== version) throw new AppError('conflict', 'Someone else changed this record. Reload and try again.');
      const { contacts, addresses, consents: given, phone, email, nationalId, ...fields } = input;
      // null clears a value; absent leaves it.
      const cleared = {
        ...(phone === null && { phoneEnc: null, phoneBidx: null }),
        ...(email === null && { emailEnc: null, emailBidx: null }),
        ...(nationalId === null && { nationalIdEnc: null, nationalIdBidx: null }),
      };
      const [p] = await tx
        .update(parties)
        .set({ ...fields, ...cleared, ...sealContact(this.key, { phone, email, nationalId }), version: version + 1 })
        .where(eq(parties.id, id))
        .returning();
      await this.saveLists(tx, id, { contacts, addresses, consents: given });
      await this.toRegisters(tx, p!);
      await this.index(tx, p!);
      await this.record(p!, 'update', `Edited ${p!.name}`, { before: { name: before.name, tin: before.tin } });
      return this.detail(tx, id);
    });
  }

  /**
   * The old registers (tenants, customers, landlords, suppliers) repeat name, contacts and TIN: keep them in step.
   * They have no edit screens of their own, so this one direction is the whole sync.
   */
  private async toRegisters(tx: Tx, p: Party) {
    const phone = this.open(p.phoneEnc);
    const email = this.open(p.emailEnc);
    const own = { name: p.name, tin: p.tin, email, phoneEnc: p.phoneEnc, phoneBidx: p.phoneBidx };
    await tx.update(tenants).set(own).where(eq(tenants.partyId, p.id));
    await tx.update(customers).set(own).where(eq(customers.partyId, p.id));
    const contact = { ...(phone && { phone }), ...(email && { email }) };
    await tx.update(landlords).set({ name: p.name, tin: p.tin, contact }).where(eq(landlords.partyId, p.id));
    // A supplier's TIN is required and unique: only ever replace it with another one.
    await tx.update(suppliers).set({ name: p.name, contact, ...(p.tin && { tin: p.tin }) }).where(eq(suppliers.partyId, p.id));
  }

  setRole(id: string, role: PartyRole, status: 'active' | 'inactive') {
    const { companyId, userId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const p = await this.active(tx, id);
      if (status === 'active') {
        await tx.insert(partyRoles).values({ companyId, createdBy: userId, partyId: id, role }).onConflictDoUpdate({ target: [partyRoles.partyId, partyRoles.role], set: { status } });
      } else {
        const rows = await tx.update(partyRoles).set({ status }).where(and(eq(partyRoles.partyId, id), eq(partyRoles.role, role))).returning({ id: partyRoles.id });
        if (!rows.length) throw new AppError('not-found', 'This person does not have that role.');
      }
      await this.record(p, 'update', `${status === 'active' ? 'Added' : 'Removed'} role ${role} for ${p.name}`);
      return this.detail(tx, id);
    });
  }

  duplicates() {
    return this.tx.withTx(async (tx) => {
      const shared = (c: 'phone_bidx' | 'email_bidx' | 'tin') =>
        sql`${sql.identifier(c)} in (select ${sql.identifier(c)} from identity.parties where status = 'active' and ${sql.identifier(c)} is not null group by 1 having count(*) > 1)`;
      // shortcut: first 500 rows sharing a key; page it if a company ever has more open duplicates.
      const rows = await tx.select().from(parties).where(and(eq(parties.status, 'active'), or(shared('phone_bidx'), shared('email_bidx'), shared('tin')))).limit(500);
      const byId = new Map(rows.map((r) => [r.id, this.view(r)]));
      return { items: duplicateGroups(rows).map((g) => ({ on: g.on, parties: g.ids.map((i) => byId.get(i)!) })) };
    });
  }

  /** Every other table with a `party_id` column, including ones added by other modules. */
  private async linked(tx: Tx, writableOnly: boolean) {
    const { rows } = (await tx.execute(sql`
      select n.nspname as s, c.relname as t from pg_attribute a
      join pg_class c on c.oid = a.attrelid join pg_namespace n on n.oid = c.relnamespace
      where a.attname = 'party_id' and not a.attisdropped and c.relkind in ('r', 'p') and has_schema_privilege(n.oid, 'USAGE')
        -- by oid: the name form raises on schemas this role may not use
        and (not ${writableOnly} or has_table_privilege(c.oid, 'UPDATE'))`)) as unknown as { rows: { s: string; t: string }[] };
    return rows.filter((r) => !OWN.includes(r.t)).map((r) => ({ name: `${r.s}.${r.t}`, table: sql`${sql.identifier(r.s)}.${sql.identifier(r.t)}` }));
  }

  /** Repoints everything to the survivor. Append-only rows keep the old id; follow `mergedIntoId`. */
  merge(input: z.output<typeof s.mergeBody>) {
    const { survivorId, duplicateId, reason } = input;
    if (survivorId === duplicateId) throw new AppError('invalid', 'Choose two different records.');
    return this.tx.withTx(async (tx) => {
      // Lock in id order so two merges cannot deadlock.
      const locked = new Map<string, Party>();
      for (const id of [survivorId, duplicateId].sort()) locked.set(id, await this.active(tx, id));
      const keep = locked.get(survivorId)!;
      const dup = locked.get(duplicateId)!;

      // One preference per channel: the survivor's wins.
      await tx.execute(sql`delete from comms.comm_preferences d where d.party_id = ${duplicateId}
        and exists (select 1 from comms.comm_preferences k where k.party_id = ${survivorId} and k.channel = d.channel)`);
      for (const { table } of await this.linked(tx, true)) await tx.execute(sql`update ${table} set party_id = ${survivorId} where party_id = ${duplicateId}`);
      await tx.execute(sql`update identity.party_roles d set party_id = ${survivorId} where d.party_id = ${duplicateId}
        and not exists (select 1 from identity.party_roles k where k.party_id = ${survivorId} and k.role = d.role)`);
      await tx.delete(partyRoles).where(eq(partyRoles.partyId, duplicateId));
      await tx.update(partyContacts).set({ partyId: survivorId }).where(eq(partyContacts.partyId, duplicateId));
      await tx.update(partyAddresses).set({ partyId: survivorId, isPrimary: false }).where(eq(partyAddresses.partyId, duplicateId));
      // A withdrawal on either record stands.
      await tx.execute(sql`update identity.consents k set granted = false, at = d.at from identity.consents d
        where k.party_id = ${survivorId} and d.party_id = ${duplicateId} and d.channel = k.channel and d.purpose = k.purpose and not d.granted`);
      await tx.execute(sql`update identity.consents d set party_id = ${survivorId} where d.party_id = ${duplicateId}
        and not exists (select 1 from identity.consents k where k.party_id = ${survivorId} and k.channel = d.channel and k.purpose = d.purpose)`);
      await tx.delete(consents).where(eq(consents.partyId, duplicateId));

      await this.endSessions(tx, duplicateId);
      const [account] = await tx.select({ id: partyAccounts.id }).from(partyAccounts).where(eq(partyAccounts.partyId, survivorId));
      await tx.update(partyAccounts).set(account ? { status: 'disabled' } : { partyId: survivorId }).where(eq(partyAccounts.partyId, duplicateId));

      // Fill the survivor's gaps; keep a differing phone or email as a contact.
      const gaps = Object.fromEntries((['phoneEnc', 'phoneBidx', 'emailEnc', 'emailBidx', 'nationalIdEnc', 'nationalIdBidx', 'tin'] as const).filter((k) => !keep[k] && dup[k]).map((k) => [k, dup[k]]));
      const otherPhone = keep.phoneBidx && dup.phoneBidx && keep.phoneBidx !== dup.phoneBidx;
      const otherEmail = keep.emailBidx && dup.emailBidx && keep.emailBidx !== dup.emailBidx;
      if (otherPhone || otherEmail) {
        await tx.insert(partyContacts).values({
          companyId: keep.companyId,
          partyId: survivorId,
          name: dup.name,
          title: 'From merged record',
          ...(otherPhone && { phoneEnc: dup.phoneEnc, phoneBidx: dup.phoneBidx }),
          ...(otherEmail && { emailEnc: dup.emailEnc, emailBidx: dup.emailBidx }),
        });
      }
      await tx.update(parties).set({ ...gaps, version: keep.version + 1 }).where(eq(parties.id, survivorId));
      await tx
        .update(parties)
        .set({ status: 'merged', mergedIntoId: survivorId, phoneEnc: null, phoneBidx: null, emailEnc: null, emailBidx: null, nationalIdEnc: null, nationalIdBidx: null, version: dup.version + 1 })
        .where(eq(parties.id, duplicateId));
      await this.search.remove(tx, 'party', duplicateId);
      await this.record(keep, 'update', `Merged ${dup.name} into ${keep.name}`, { reason, before: { duplicateId, duplicateName: dup.name } });
      return this.detail(tx, survivorId);
    });
  }

  /** Everything held about one person, as JSON. */
  export(id: string) {
    return this.tx.withTx(async (tx) => {
      const person = await this.detail(tx, id);
      const nationalId = this.open((await this.load(tx, id)).nationalIdEnc);
      const records: Record<string, Record<string, unknown>[]> = {};
      for (const { name, table } of await this.linked(tx, false)) {
        const { rows } = (await tx.execute(sql`select * from ${table} where party_id = ${id}`)) as unknown as { rows: Record<string, unknown>[] };
        if (rows.length) records[name] = rows.map((r) => Object.fromEntries(Object.entries(r).filter(([k]) => !/(_enc|_bidx)$|^company_id$|^secret$/.test(k))));
      }
      const leaseRows = await tx.select().from(leases).where(inArray(leases.tenantId, tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.partyId, id))));
      const orderRows = await tx.select().from(orders).where(inArray(orders.customerId, tx.select({ id: customers.id }).from(customers).where(eq(customers.partyId, id))));
      await this.record(person, 'export', `Exported the data of ${person.name}`);
      return { exportedAt: this.clock.now(), person: { ...person, nationalId }, records: { ...records, leases: leaseRows, orders: orderRows } };
    });
  }

  private async endSessions(tx: Tx, partyId: string) {
    await tx.update(partySessions).set({ revokedAt: this.clock.now() }).where(eq(partySessions.partyId, partyId));
  }

  /**
   * Erases personal details, keeps money records (amounts, refs, TIN of companies). Landlords we paid and
   * suppliers we ordered from keep their name (tax records). The append-only audit log is not rewritten.
   */
  anonymise(id: string, reason: string) {
    return this.tx.withTx(async (tx) => {
      const p = await this.active(tx, id);
      const tenantIds = (await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.partyId, id))).map((r) => r.id);
      const customerIds = (await tx.select({ id: customers.id }).from(customers).where(eq(customers.partyId, id))).map((r) => r.id);
      if (tenantIds.length && (await tx.select({ id: leases.id }).from(leases).where(and(inArray(leases.tenantId, tenantIds), eq(leases.status, 'active'))).limit(1)).length)
        throw new AppError('conflict', 'End the active lease first.');
      if (customerIds.length && (await tx.select({ id: orders.id }).from(orders).where(and(inArray(orders.customerId, customerIds), sql`${orders.status} not in ('delivered', 'cancelled')`)).limit(1)).length)
        throw new AppError('conflict', 'Finish or cancel the open orders first.');

      const gone = 'Anonymised';
      const noPii = { phoneEnc: null, phoneBidx: null };
      await tx.update(tenants).set({ ...noPii, name: gone, email: null, idNumberEnc: null, idNumberBidx: null, ...(p.kind === 'person' && { tin: null }) }).where(eq(tenants.partyId, id));
      await tx.update(customers).set({ ...noPii, name: gone, email: null, address: '', ...(p.kind === 'person' && { tin: null }) }).where(eq(customers.partyId, id));
      // Names on money records must be kept for tax (10 years); a landlord or supplier we never paid or ordered from is redacted too.
      const landlordIds = (await tx.select({ id: landlords.id }).from(landlords).where(eq(landlords.partyId, id))).map((r) => r.id);
      const supplierIds = (await tx.select({ id: suppliers.id }).from(suppliers).where(eq(suppliers.partyId, id))).map((r) => r.id);
      const keepName =
        (landlordIds.length > 0 && (await tx.select({ id: payouts.id }).from(payouts).where(inArray(payouts.landlordId, landlordIds)).limit(1)).length > 0) ||
        (supplierIds.length > 0 && (await tx.select({ id: purchaseOrders.id }).from(purchaseOrders).where(inArray(purchaseOrders.supplierId, supplierIds)).limit(1)).length > 0);
      await tx.update(landlords).set({ contact: {}, ...(!keepName && { name: gone }) }).where(eq(landlords.partyId, id));
      await tx.update(suppliers).set({ contact: {}, ...(!keepName && { name: gone }) }).where(eq(suppliers.partyId, id));
      // File names and unsigned signature requests can carry the name; signed papers stay as signed (their hash covers them).
      const about = [id, ...tenantIds, ...customerIds, ...(keepName ? [] : [...landlordIds, ...supplierIds])];
      const linked = tx.select({ id: documentLinks.documentId }).from(documentLinks).where(inArray(documentLinks.entityId, about));
      await tx.update(documents).set({ name: sql`'Anonymised ' || right(${documents.id}::text, 8) || coalesce(substring(${documents.name} from '\\.[a-zA-Z0-9]+$'), '')`, tags: [] }).where(inArray(documents.id, linked));
      await tx.update(signatures).set({ signerName: gone }).where(and(eq(signatures.signerPartyId, id), isNull(signatures.signedAt)));
      await tx.update(messages).set({ to: null, subject: '', body: encrypt(this.key, gone) }).where(eq(messages.partyId, id));
      await tx.delete(paymentMethods).where(eq(paymentMethods.partyId, id));
      const accounts = tx.select({ id: partyAccounts.id }).from(partyAccounts).where(eq(partyAccounts.partyId, id));
      await tx.delete(partyPasskeys).where(inArray(partyPasskeys.userId, accounts));
      const sales = tx.select({ id: ticketSales.id }).from(ticketSales).where(eq(ticketSales.partyId, id));
      await tx.update(tickets).set({ holder: gone }).where(inArray(tickets.saleId, sales));
      await tx.update(ticketSales).set({ buyerName: gone, buyerPhone: null, buyerEmail: null }).where(eq(ticketSales.partyId, id));
      for (const [type, ids] of [['tenant', tenantIds], ['customer', customerIds], ['party', [id]]] as const) for (const one of ids) await this.search.remove(tx, type, one);

      await tx.delete(partyContacts).where(eq(partyContacts.partyId, id));
      await tx.delete(partyAddresses).where(eq(partyAddresses.partyId, id));
      await tx.update(consents).set({ granted: false, at: this.clock.now(), source: 'anonymise' }).where(eq(consents.partyId, id));
      await tx.update(dataRequests).set({ resultEnc: null }).where(eq(dataRequests.partyId, id));
      await this.endSessions(tx, id);
      await tx.update(partyAccounts).set({ status: 'disabled', passwordHash: null }).where(eq(partyAccounts.partyId, id));
      await tx.delete(otpCodes).where(eq(otpCodes.partyId, id));
      await tx
        .update(parties)
        .set({ ...(!keepName && { name: gone }), ...(p.kind === 'person' && { tin: null }), ...noPii, emailEnc: null, emailBidx: null, nationalIdEnc: null, nationalIdBidx: null, status: 'anonymised', anonymisedAt: this.clock.now(), version: p.version + 1 })
        .where(eq(parties.id, id));
      await this.record({ id, name: gone }, 'delete', 'Anonymised a person', { reason });
      return { id, status: 'anonymised' as const };
    });
  }
}
