/** Zod request shapes for the real-estate routes. Money arrives as a digit string. */
import { z } from 'zod';
import { IsoDate, PaymentMethod, Period, Phone, Tin } from '../domain/common.js';
import { MaintenanceTicket, DealStage, PropertyType, RentFrequency, Unit, UnitType, Deal } from '../domain/real-estate.js';
import { Money } from '../shared/money.js';
import { pageQuerySchema } from '../shared/pagination.js';

export const uuid = z.uuid();
export const slug = z.string().min(1).max(120);
export const ref = z.string().min(1).max(40);
export const period = Period;

const text = (max: number) => z.string().trim().max(max);
const required = (max: number) => text(max).min(1);
const amount = Money.positive;
const zeroUp = Money.schema.refine((v) => v >= 0n, 'must be 0 or more');
const upi = z.string().trim().regex(/^\d\/\d{2}\/\d{2}\/\d{2}\/\d{3,5}$/, 'Use the format 1/02/05/03/1234.');
const bps = (max: number) => z.number().int().min(0).max(max);

const search = z.string().trim().max(80).optional();
export const listQuery = pageQuerySchema.extend({ q: search });
export const propertiesQuery = pageQuerySchema.extend({ q: search, status: z.enum(['active', 'archived']).optional(), type: PropertyType.optional(), landlordId: uuid.optional() });
export const cardsQuery = pageQuerySchema.extend({
  q: search,
  tab: z.enum(['all', 'apartments', 'houses', 'offices', 'commercial', 'archived']).optional(),
  /** Neighbourhoods, landlord ids and unit states, comma-separated like the URL. */
  location: z.string().max(1000).optional(),
  landlord: z.string().max(2000).optional(),
  vacancy: z.string().max(100).optional(),
});
export const expiringQuery = z.object({ days: z.coerce.number().int().min(1).max(365).default(60) });
export const overviewQuery = z.object({ period: Period.optional(), months: z.coerce.number().int().min(1).max(24).default(6) });
export const receiptsQuery = pageQuerySchema.extend({
  from: IsoDate.optional(),
  to: IsoDate.optional(),
  propertyId: uuid.optional(),
  q: z.string().trim().max(80).optional(),
  /** Property slugs and payment methods, comma-separated like the URL. */
  property: z.string().max(1000).optional(),
  method: z.string().max(100).optional(),
  month: Period.optional(),
});
export const arrearsQuery = pageQuerySchema.extend({ q: search, propertyId: uuid.optional(), bucket: z.enum(['1-15', '16-30', '30+']).optional(), /** Property ids, comma-separated. */ property: z.string().max(2000).optional() });
export const tenanciesQuery = pageQuerySchema.extend({
  status: z.string().max(20).optional(),
  propertyId: uuid.optional(),
  q: z.string().trim().max(80).optional(),
  property: z.string().max(1000).optional(),
  tab: z.enum(['all', 'active', 'overdue', 'ending', 'upcoming', 'ended']).default('all'),
});

export const newUnit = z.object({
  label: required(30),
  type: UnitType,
  floor: z.number().int().min(-5).max(100),
  sizeSqm: z.number().int().positive(),
  rent: amount,
  hold: Unit.shape.hold,
});
export const newUnits = z.array(newUnit).min(1, 'Add at least one unit.').max(500);
export const createPropertySchema = z.object({
  name: required(120),
  type: PropertyType,
  district: required(60),
  sector: required(60),
  street: required(120),
  upi,
  description: text(2000).optional(),
  amenities: z.array(required(60)).max(50).default([]),
  landlordId: uuid,
  commissionBps: bps(3000).optional(),
  units: newUnits,
});
export const updatePropertySchema = z.object({
  name: required(120).optional(),
  description: text(2000).optional(),
  address: required(200).optional(),
  amenities: z.array(required(60)).max(50).optional(),
  commissionPct: z.number().min(0).max(30).nullable().optional(),
});
export const updateUnitSchema = z.object({ ...newUnit.omit({ hold: true }).shape, hold: z.enum(['maintenance', 'reserved']).nullable() }).partial();
export const archiveSchema = z.object({ archived: z.boolean() });

export const createLandlordSchema = z.object({
  name: text(120).min(2, "Enter the landlord's name."),
  kind: z.enum(['person', 'company']),
  phone: Phone.optional(),
  email: z.email().optional(),
  tin: Tin.optional(),
  commissionBps: bps(5000).default(1000),
  paymentDay: z.number().int().min(1).max(28).default(10),
  bankName: required(60).default('Bank of Kigali'),
  account: text(40).optional(),
});
export const createTenantSchema = z.object({
  name: text(120).min(2, "Enter the tenant's full name."),
  kind: z.enum(['person', 'company']),
  phone: Phone.optional(),
  email: z.email().optional(),
  idNumber: required(30).optional(),
  tin: Tin.optional(),
});

const months = z.number().int().min(1).max(120);
const dueDay = z.number().int().min(1).max(28);
export const leaseTermsSchema = z.object({
  escalation: z.object({ type: z.enum(['percent', 'step']), value: z.coerce.number().positive().max(100_000_000), noticeDays: z.coerce.number().int().min(0).max(180).default(60) }).optional(),
  currency: z.enum(['RWF', 'USD']).default('RWF'),
  rentForeign: z.coerce.number().positive().optional(),
  guarantor: z.object({ name: text(120), phone: text(20).optional(), idNumber: text(40).optional() }).optional(),
  extras: z.array(z.object({ name: text(80), monthly: z.coerce.number().int().nonnegative() })).max(10).optional(),
  breakClause: text(500).optional(),
  noticeDays: z.coerce.number().int().min(0).max(365).default(30),
  /** RWF per unit of `currency` used to price the first charges. */
  fxRate: z.coerce.number().positive().max(100_000).optional(),
}).refine((t) => t.currency === 'RWF' || (t.rentForeign && t.fxRate), { message: 'Give the USD rent and the rate.', path: ['rentForeign'] });

export const createLeaseSchema = z.object({
  terms: leaseTermsSchema.optional(),
  unitId: uuid,
  tenantId: uuid,
  start: IsoDate,
  months,
  rent: amount,
  serviceCharge: zeroUp.optional(),
  frequency: RentFrequency,
  dueDay,
  deposit: zeroUp,
  lateFee: z.object({ bps: z.number().int().min(100).max(2000), afterDays: z.number().int().min(1).max(60) }).optional(),
  renewalReminderDays: z.number().int().min(0).max(180).optional(),
  notes: text(300).optional(),
  moveIn: z.object({ date: IsoDate, electricity: text(40).optional(), water: text(40).optional(), keys: z.number().int().min(0), checklist: z.array(text(80)).max(50) }).optional(),
});
export const renewSchema = z.object({ months, rent: amount, dueDay: dueDay.optional() });
export const endSchema = z.object({ moveOut: IsoDate, reason: required(300), by: z.enum(['tenant', 'landlord']) });

export const paymentSchema = z.object({
  amount,
  method: PaymentMethod,
  accountId: uuid.optional(),
  reference: text(80).default(''),
  date: IsoDate.optional(),
  payerPhone: Phone.optional(),
  note: text(200).optional(),
});
export const momoRequestSchema = z.object({ amount, phone: Phone, method: z.enum(['momo', 'airtel']).default('momo') });
export const momoStatusQuery = z.object({ method: z.enum(['momo', 'airtel']).default('momo') });
export const reverseSchema = z.object({ reason: text(200).optional() });
export const remindSchema = z.object({ leaseIds: z.array(uuid).min(1).max(200), channel: z.enum(['sms', 'email']), message: required(500) });

export const payoutSchema = z.object({ period: Period, amount: amount.optional(), method: z.enum(['bank', 'momo']), note: text(200).optional() });
export const accountSchema = z.object({ accountId: uuid.optional() });
export const commissionsQuery = z.object({
  periods: z.string().transform((s) => s.split(',')).pipe(z.array(Period).min(1).max(24)).optional(),
  chartMonths: z.coerce.number().int().min(1).max(24).default(6),
});
export const receiveSchema = z.object({ accountId: uuid.optional(), date: IsoDate, method: z.enum(['bank', 'momo']).default('bank'), reference: required(80) });
export const adjustmentSchema = z.object({ amount: zeroUp, reason: text(300).min(5, 'Say why (at least 5 characters).') });
export const landlordRateSchema = z.object({ bps: bps(5000) });
export const propertyRateSchema = z.object({ bps: bps(3000).nullable() });

/** `a,b,c` as the screens write filters in the URL. */
const many = <T extends z.ZodType<unknown, string>>(item: T) => z.string().max(2000).transform((v) => v.split(',')).pipe(z.array(item).max(100)).optional();
const flag = z.stringbool().optional();
export const ticketsQuery = pageQuerySchema.extend({
  status: many(MaintenanceTicket.shape.status),
  priority: many(MaintenanceTicket.shape.priority),
  propertyId: uuid.optional(),
  /** Property slugs. */
  property: many(slug),
  assigneeId: uuid.optional(),
  category: many(MaintenanceTicket.shape.category.unwrap()),
  /** Only tickets closed on or after this day, or still open. */
  resolvedSince: IsoDate.optional(),
  q: search,
});
const category = MaintenanceTicket.shape.category.unwrap();
export const issueSchema = z.object({
  propertyId: uuid,
  unitId: uuid.optional(),
  category,
  priority: MaintenanceTicket.shape.priority,
  title: text(120).min(3, 'Describe the issue in a few words.'),
  description: text(2000).optional(),
  reportedBy: text(120).optional(),
  estCost: zeroUp.optional(),
  assigneeId: uuid.optional(),
});
export const ticketPatchSchema = z.object({
  priority: MaintenanceTicket.shape.priority.optional(),
  category: category.optional(),
  vendor: text(120).optional(),
  estCost: zeroUp.optional(),
  description: text(2000).optional(),
  assigneeId: uuid.nullable().optional(),
});
export const photosSchema = z.object({ uploadKeys: z.array(required(300)).min(1).max(10) });
export const ticketStatusSchema = z.object({ status: z.enum(['open', 'assigned', 'in-progress', 'cancelled']) });
export const closeSchema = z.object({ cost: zeroUp, chargeTo: z.enum(['landlord', 'tenant', 'pec']), vendor: text(120).optional(), note: text(300).optional() });

export const dealsQuery = pageQuerySchema.extend({
  stage: DealStage.optional(),
  ownerId: uuid.optional(),
  kind: many(Deal.shape.kind),
  /** The pipeline board: nothing withdrawn, completed only this year. */
  board: flag,
  q: search,
});
export const listingSchema = z.object({
  title: required(120),
  kind: Deal.shape.kind,
  location: required(120),
  seller: required(120),
  price: amount,
  commissionPct: z.number().min(0.5).max(10),
  upi: upi.optional(),
  sizeSqm: z.number().int().positive().optional(),
});
export const stageSchema = z.object({
  stage: DealStage,
  buyer: text(120).optional(),
  offerAmount: amount.optional(),
  offerExpires: IsoDate.optional(),
  agreedPrice: amount.optional(),
  agreementDocument: text(200).optional(),
  titleTransferOn: IsoDate.optional(),
  reason: text(300).optional(),
});
export const buyerPaymentSchema = z.object({ amount, accountId: uuid.optional(), method: PaymentMethod.default('bank'), reference: text(80).default(''), date: IsoDate.optional() });

export type In<S extends z.ZodType> = z.output<S>;
