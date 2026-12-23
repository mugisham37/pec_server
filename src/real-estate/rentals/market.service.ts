/** Listings, leads, viewings and applications (plan §6.1, flows 1 and 2). */
import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, gte, inArray, sql } from 'drizzle-orm';
import { z } from 'zod';
import { CommsService } from '../../comms/comms.service.js';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/database.module.js';
import { users } from '../../database/schema/identity.js';
import { properties, tenants, units } from '../../database/schema/real-estate.js';
import { rentalRecords as R } from '../../database/schema/rentals.js';
import { TxService } from '../../database/tx.service.js';
import { addDays } from '../../domain/dates.js';
import { linkParty } from '../../parties/link.js';
import { PaymentsService } from '../../payments/payments.service.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { encrypt } from '../../shared/auth/secrets.js';
import { Clock } from '../../shared/clock.js';
import { AppError } from '../../shared/errors.js';
import { offsetOf, toPage } from '../../shared/pagination.js';
import { StorageService } from '../../shared/storage/storage.service.js';
import { LeasesService } from '../leases.service.js';
import { add, big, find, must, patch, rwf, systemActor, type Rec } from './records.js';
import { day, one, phone, req, str, unitOf } from './shared.js';
import type { Register } from './types.js';

export const listingFilters = z.object({
  kind: z.enum(['rent', 'sale']).optional(),
  q: z.string().max(80).optional(),
  district: z.string().max(60).optional(),
  sector: z.string().max(60).optional(),
  type: z.string().max(30).optional(),
  minPrice: z.coerce.number().int().nonnegative().optional(),
  maxPrice: z.coerce.number().int().nonnegative().optional(),
  bedrooms: z.coerce.number().int().min(0).max(20).optional(),
  furnished: z.stringbool().optional(),
  parking: z.stringbool().optional(),
  featured: z.stringbool().optional(),
  sort: z.enum(['price', '-price', '-createdAt']).default('-createdAt'),
  limit: z.coerce.number().int().min(1).max(60).default(24),
  cursor: z.string().max(200).optional(),
});

// Web forms send "" for an empty optional field.
const email = z.preprocess((v) => (v === '' ? undefined : v), z.email().optional());
const person = { name: req.max(120), phone, email };
export const viewingBody = z.object({ slotId: z.string().max(80), ...person });
export const applicationBody = z.object({
  ...person,
  nationalId: req.max(40),
  moveIn: day,
  employer: req.max(120),
  monthlyIncome: rwf,
  referenceName: req.max(120),
  referencePhone: phone,
  documentsNote: str.optional(),
  consent: z.union([z.literal(true), z.literal('yes')]),
});
export const landlordLeadBody = z.object({ ...person, district: req.max(60), propertyType: req.max(40), message: str.optional() });

const SLOT_HOURS = [10, 14, 16];
const listingShape = z.object({
  kind: z.enum(['rent', 'sale']).default('rent'),
  unitId: z.uuid().optional(),
  propertyId: z.uuid().optional(),
  title: req.max(160),
  price: rwf.optional(),
  description: str.optional(),
  availableFrom: day.optional(),
  bedrooms: z.coerce.number().int().min(0).max(20).optional(),
  bathrooms: z.coerce.number().int().min(0).max(20).optional(),
  furnished: z.coerce.boolean().optional(),
  parking: z.coerce.boolean().optional(),
  featured: z.coerce.boolean().optional(),
  features: z.union([z.array(req), z.string().transform((s) => s.split(',').map((f) => f.trim()).filter(Boolean))]).optional(),
  lat: z.coerce.number().min(-90).max(90).optional(),
  lng: z.coerce.number().min(-180).max(180).optional(),
});

@Injectable()
export class MarketService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly comms: CommsService,
    private readonly payments: PaymentsService,
    private readonly storage: StorageService,
    private readonly leases: LeasesService,
    private readonly audit: AuditService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }

  registers(): Record<string, Register> {
    return {
      listings: {
        prefix: 'LST',
        status: 'draft',
        schema: listingShape,
        create: async ({ tx, body }) => {
          if (body.unitId) {
            const { unit, property } = await unitOf(tx, body.unitId);
            body.price ??= String(unit.rent);
            body.propertyId = property.id;
          }
          if (!body.propertyId) throw new AppError('invalid', 'Pick a unit or a property.');
          const p = one(await tx.select().from(properties).where(eq(properties.id, body.propertyId)), 'Property');
          body.price ??= p.salePrice?.toString();
          if (!body.price) throw new AppError('invalid', 'Give the price.');
          Object.assign(body, { district: p.district, sector: p.sector ?? undefined, propertyType: p.type });
          return { propertyId: p.id, unitId: body.unitId, amount: BigInt(body.price) };
        },
        actions: {
          publish: { from: ['draft', 'unpublished', 'let'], to: 'published' },
          unpublish: { from: ['published'], to: 'unpublished' },
          let: { from: ['published'], to: 'let' },
          photo: {
            schema: z.object({ uploadKey: req }),
            pre: async (b) => ({ upload: await this.storage.verifyUpload(b.uploadKey) }),
            run: async ({ rec, body }) => {
              if (!body.upload.mime.startsWith('image/')) throw new AppError('invalid', 'Photos must be images.');
              return { data: { photos: [...((rec.data.photos as string[]) ?? []), body.upload.storageKey].slice(-20) } };
            },
          },
        },
      },
      leads: {
        prefix: 'LD',
        status: 'new',
        schema: z.object({ ...person, phone: phone.optional(), source: z.enum(['website', 'walk-in', 'phone', 'referral', 'listing-site']).default('phone'), interest: z.enum(['rent', 'sale', 'landlord']).default('rent'), listingId: z.uuid().optional(), note: str.optional() }),
        create: async ({ body }) => ({ parentId: body.listingId }),
        actions: {
          contact: { from: ['new'], to: 'contacted' },
          qualify: { from: ['new', 'contacted'], to: 'qualified' },
          convert: { from: ['qualified', 'contacted'], to: 'converted' },
          lose: { schema: z.object({ reason: req }), to: 'lost', run: async ({ body }) => ({ data: { lostReason: body.reason } }) },
        },
      },
      viewings: {
        prefix: 'VW',
        status: 'booked',
        schema: z.object({ unitId: z.uuid(), at: z.coerce.date(), assigneeId: z.uuid(), ...person }),
        create: async ({ tx, body }) => this.viewing(tx, body.unitId, body.assigneeId, body.at),
        actions: {
          done: { from: ['booked'], to: 'done', schema: z.object({ outcome: req }), run: async ({ body }) => ({ data: { outcome: body.outcome } }) },
          'no-show': { from: ['booked'], to: 'no-show' },
          cancel: { from: ['booked'], to: 'cancelled', run: async () => ({ key: null }) },
        },
      },
      applications: {
        prefix: 'APP',
        status: 'submitted',
        schema: applicationBody.extend({ unitId: z.uuid() }),
        create: async ({ tx, body }) => this.prepareApplication(tx, body.unitId, body),
        actions: {
          screen: {
            from: ['submitted', 'screening'],
            to: 'screening',
            schema: z.object({ idVerified: z.coerce.boolean().default(false), incomeVerified: z.coerce.boolean().default(false), referencesChecked: z.coerce.boolean().default(false), note: str.optional() }),
            run: async ({ body }) => ({ data: { screening: body } }),
          },
          approve: {
            from: ['screening'],
            to: 'approved',
            schema: z.object({ reason: str.optional(), holdingDeposit: rwf.optional() }),
            run: async ({ tx, user, rec, body }) => this.approve(tx, user.userId, rec, body),
          },
          decline: {
            from: ['submitted', 'screening', 'approved'],
            to: 'declined',
            schema: z.object({ reason: req }),
            run: async ({ tx, rec, body }) => {
              await this.tell(rec, `your application ${rec.ref} was not successful: ${body.reason}`);
              return { data: { note: body.reason } };
            },
          },
          lease: {
            from: ['approved', 'deposit-paid'],
            to: 'leased',
            schema: z.object({ start: day, months: z.coerce.number().int().min(1).max(120), rent: rwf, deposit: rwf, dueDay: z.coerce.number().int().min(1).max(28).default(5) }),
            run: async ({ tx, user, rec, body }) => {
              if (rec.status === 'approved' && big(rec.data.holdingDeposit) > 0n) throw new AppError('conflict', 'The holding deposit is not paid yet.');
              let [tenant] = await tx.select({ id: tenants.id }).from(tenants).where(eq(tenants.partyId, rec.partyId!)).limit(1);
              tenant ??= await this.leases.createTenant(user, { name: rec.data.name as string, kind: 'person', phone: (rec.data.phone as string).replaceAll(' ', ''), email: rec.data.email as string | undefined });
              const { lease } = await this.leases.createDraft(user, { unitId: rec.unitId!, tenantId: tenant!.id, start: body.start, months: body.months, rent: BigInt(body.rent), deposit: BigInt(body.deposit), dueDay: body.dueDay, frequency: 'monthly' });
              return { leaseId: lease.id, data: { leaseRef: lease.ref } };
            },
          },
        },
      },
    };
  }

  private async tell(rec: Rec, body: string) {
    await this.comms.send('application.update', { partyId: rec.partyId! }, { name: rec.data.name as string, body }, { type: 'application', id: rec.id });
  }

  private async approve(tx: Tx, userId: string, rec: Rec, body: { reason?: string; holdingDeposit?: string }) {
    const { unit } = await unitOf(tx, rec.unitId!);
    const holdingDeposit = body.holdingDeposit ?? String(unit.rent);
    let paymentId: string | undefined;
    if (BigInt(holdingDeposit) > 0n) {
      // The handler reads the amount back from the record, so it must be on it first.
      await tx.update(R).set({ amount: BigInt(holdingDeposit) }).where(eq(R.id, rec.id));
      const intent = await this.payments.createIntent(systemActor(), { purpose: 'deposit', subject: { type: 'application', id: rec.id }, method: 'momo', phone: (rec.data.phone as string).replaceAll(' ', '') });
      paymentId = intent.id;
    }
    await this.tell(rec, paymentId ? `your application ${rec.ref} is approved. Pay the holding deposit of ${BigInt(holdingDeposit).toLocaleString('en-US')} RWF from your account.` : `your application ${rec.ref} is approved.`);
    return { amount: BigInt(holdingDeposit), data: { holdingDeposit, paymentId, note: body.reason, decidedBy: userId } };
  }

  /* ── viewings ──────────────────────────────────────────── */

  private async viewing(tx: Tx, unitId: string, agentId: string, at: Date) {
    const { property } = await unitOf(tx, unitId);
    if (at <= this.clock.now()) throw new AppError('invalid', 'Pick a time in the future.');
    // One agent, one place at a time: the unique key refuses a double booking.
    return { unitId, propertyId: property.id, assigneeId: agentId, at, key: `${agentId}|${at.toISOString()}` };
  }

  /** shortcut: every real-estate staff member offers 10:00, 14:00 and 16:00 on the next 7 working days; add per-agent calendars when they differ. */
  slots(unitId: string) {
    return this.tx.withTx(async (tx) => {
      await unitOf(tx, unitId);
      const agents = await tx.select({ id: users.id, name: users.name }).from(users).where(and(eq(users.departmentId, 'real-estate'), eq(users.status, 'active'))).limit(5);
      const taken = new Set((await find(tx, 'viewings', eq(R.status, 'booked'), gte(R.at, this.clock.now()))).map((v) => v.key));
      const out: { id: string; startsAt: string; agent: string }[] = [];
      for (let i = 1, days = 0; days < 7; i++) {
        const date = addDays(this.clock.today(), i);
        if (new Date(`${date}T00:00:00Z`).getUTCDay() === 0) continue;
        days++;
        for (const h of SLOT_HOURS) {
          const startsAt = new Date(`${date}T${h}:00:00+02:00`).toISOString();
          const agent = agents.find((a) => !taken.has(`${a.id}|${startsAt}`));
          if (agent) out.push({ id: `${agent.id}|${startsAt}`, startsAt, agent: agent.name.split(' ')[0]! });
        }
      }
      return out;
    });
  }

  book(unitId: string, body: z.output<typeof viewingBody>) {
    const [agentId = '', startsAt = ''] = body.slotId.split('|');
    return this.tx.withTx(async (tx) => {
      const offered = await this.slots(unitId);
      if (!offered.some((s) => s.id === body.slotId)) throw new AppError('conflict', 'That time was just taken. Pick another.');
      const { slotId: _, ...who } = body;
      const columns = await this.viewing(tx, unitId, agentId, new Date(startsAt));
      const partyId = await linkParty(tx, this.key, { name: who.name, phone: who.phone, email: who.email, role: 'tenant' });
      await add(tx, 'leads', 'LD', { status: 'new', unitId, partyId, data: { ...who, source: 'website', interest: 'rent' } });
      const row = await add(tx, 'viewings', 'VW', { status: 'booked', ...columns, partyId, data: who });
      const { unit, property } = await unitOf(tx, unitId);
      await this.comms.send('viewing.booked', { partyId }, { name: who.name, unit: `${property.name} ${unit.label}`, when: new Intl.DateTimeFormat('en-GB', { dateStyle: 'medium', timeStyle: 'short', timeZone: 'Africa/Kigali' }).format(row.at!) }, { type: 'viewing', id: row.id });
      return { ref: row.ref };
    });
  }

  /* ── applications and leads from the public site ───────── */

  private async prepareApplication(tx: Tx, unitId: string, body: Record<string, unknown>) {
    const { property } = await unitOf(tx, unitId);
    const nationalId = String(body.nationalId);
    const partyId = await linkParty(tx, this.key, { name: String(body.name), phone: String(body.phone), email: body.email as string | undefined, nationalId, role: 'tenant' });
    body.nationalId = `••••${nationalId.slice(-4)}`;
    body.nationalIdEnc = encrypt(this.key, nationalId);
    return { unitId, propertyId: property.id, partyId };
  }

  apply(unitId: string, input: z.output<typeof applicationBody>) {
    return this.tx.withTx(async (tx) => {
      const body: Record<string, unknown> = { ...input };
      const columns = await this.prepareApplication(tx, unitId, body);
      const [open] = await find(tx, 'applications', eq(R.unitId, unitId), eq(R.partyId, columns.partyId), inArray(R.status, ['submitted', 'screening', 'approved', 'deposit-paid']));
      if (open) return { ref: open.ref };
      const row = await add(tx, 'applications', 'APP', { status: 'submitted', ...columns, data: body });
      await this.audit.record({ action: 'create', entity: 'application', entityId: row.id, entityRef: row.ref, summary: `Application ${row.ref} received` });
      return { ref: row.ref };
    });
  }

  /** Status only: nothing personal. */
  applicationStatus(ref: string) {
    return this.tx.withTx(async (tx) => {
      const a = await must(tx, 'applications', ref);
      const { unit, property } = await unitOf(tx, a.unitId!);
      return { ref: a.ref, status: a.status, unitTitle: `${property.name} ${unit.label}`, updatedAt: a.updatedAt, note: a.data.note as string | undefined, paymentId: a.status === 'approved' ? (a.data.paymentId as string | undefined) : undefined };
    });
  }

  landlordLead(body: z.output<typeof landlordLeadBody>) {
    return this.tx.withTx(async (tx) => {
      await add(tx, 'leads', 'LD', { status: 'new', data: { ...body, source: 'website', interest: 'landlord' } });
    });
  }

  /* ── public search ─────────────────────────────────────── */

  private async photos(keys: unknown) {
    return Promise.all(((keys as string[] | undefined) ?? []).map((k) => (k.startsWith('http') || k.startsWith('/') ? k : this.storage.presignDownload(k))));
  }

  private async card(row: { listing: Rec; sizeSqm: number | null }) {
    const d = row.listing.data;
    const [photo] = await this.photos((d.photos as string[] | undefined)?.slice(0, 1));
    return {
      id: row.listing.id,
      kind: d.kind,
      title: d.title,
      district: d.district,
      sector: d.sector,
      price: row.listing.amount,
      bedrooms: d.bedrooms,
      bathrooms: d.bathrooms,
      areaSqm: row.sizeSqm ?? undefined,
      photo,
      unitId: row.listing.unitId ?? undefined,
      propertyId: row.listing.propertyId,
      availableFrom: d.availableFrom,
      lat: d.lat,
      lng: d.lng,
    };
  }

  private published(tx: Tx, ...where: Parameters<typeof and>) {
    return tx.select({ listing: R, sizeSqm: units.sizeSqm }).from(R).leftJoin(units, eq(units.id, R.unitId)).where(and(eq(R.kind, 'listings'), eq(R.status, 'published'), ...where)).$dynamic();
  }

  listings(f: z.output<typeof listingFilters>) {
    const text = (k: string) => sql`${R.data}->>${k}`;
    const offset = f.cursor ? offsetOf(f.cursor) : 0;
    return this.tx.withTx(async (tx) => {
      const rows = await this.published(
        tx,
        f.kind ? sql`${text('kind')} = ${f.kind}` : undefined,
        f.district ? sql`${text('district')} = ${f.district}` : undefined,
        f.sector ? sql`${text('sector')} = ${f.sector}` : undefined,
        f.type ? sql`${text('propertyType')} = ${f.type}` : undefined,
        f.q ? sql`concat_ws(' ', ${text('title')}, ${text('district')}, ${text('sector')}, ${text('description')}) ilike ${`%${f.q.replace(/[\\%_]/g, '\\$&')}%`}` : undefined,
        f.minPrice !== undefined ? sql`${R.amount} >= ${f.minPrice}` : undefined,
        f.maxPrice !== undefined ? sql`${R.amount} <= ${f.maxPrice}` : undefined,
        f.bedrooms !== undefined ? sql`(${text('bedrooms')})::int >= ${f.bedrooms}` : undefined,
        f.furnished ? sql`${text('furnished')} = 'true'` : undefined,
        f.parking ? sql`${text('parking')} = 'true'` : undefined,
        f.featured ? sql`${text('featured')} = 'true'` : undefined,
      )
        .orderBy(f.sort === 'price' ? R.amount : f.sort === '-price' ? desc(R.amount) : desc(R.id), desc(R.id))
        .offset(offset)
        .limit(f.limit + 1);
      const p = toPage(rows, f.limit, () => offset + f.limit);
      return { ...p, items: await Promise.all(p.items.map((r) => this.card(r))) };
    });
  }

  publicProperty(id: string) {
    return this.tx.withTx(async (tx) => {
      const p = one(await tx.select().from(properties).where(and(eq(properties.id, id), eq(properties.status, 'active'))), 'Property');
      const rows = await this.published(tx, eq(R.propertyId, id)).limit(60);
      const first = rows[0]?.listing.data;
      return { id: p.id, name: p.name, district: p.district, sector: p.sector ?? undefined, description: p.description, photos: await this.photos(p.photos), amenities: p.amenities ?? [], lat: first?.lat, lng: first?.lng, units: await Promise.all(rows.map((r) => this.card(r))) };
    });
  }

  publicUnit(id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await this.published(tx, eq(R.unitId, id)).limit(1);
      if (!row) throw new AppError('not-found', 'This place is no longer listed.');
      const { unit, property } = await unitOf(tx, id);
      const d = row.listing.data;
      const similar = await this.published(tx, sql`${R.data}->>'district' = ${property.district}`, sql`${R.id} <> ${row.listing.id}`, sql`${R.amount} between ${(row.listing.amount! * 7n) / 10n} and ${(row.listing.amount! * 13n) / 10n}`).limit(3);
      return {
        ...(await this.card(row)),
        description: d.description,
        photos: await this.photos(d.photos),
        features: d.features ?? [],
        // Default deposit: two months, as the leasing team asks.
        deposit: d.kind === 'rent' ? unit.rent * 2n : undefined,
        furnished: d.furnished,
        parking: d.parking,
        propertyName: property.name,
        similar: await Promise.all(similar.map((s) => this.card(s))),
      };
    });
  }
}
