// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
import { z } from "zod";
import { Base, Contact, Id, IsoDate, IsoDateTime, Money, PaymentMethod, Period, Ref, Slug, Tin } from "./common.js";

export const Landlord = Base.extend({
  slug: Slug,
  name: z.string(),
  contact: Contact,
  tin: Tin.optional(),
  /** Management commission on collected rent, basis points (1000 = 10%). */
  commissionBps: z.number().int().min(0).max(5000),
  paymentDay: z.number().int().min(1).max(28),
  bank: z.object({ name: z.string(), accountMasked: z.string() }),
});
export type Landlord = z.infer<typeof Landlord>;

export const PropertyType = z.enum(["apartments", "houses", "offices", "commercial", "mixed"]);
export const Property = Base.extend({
  slug: Slug,
  name: z.string(),
  landlordId: Id,
  type: PropertyType,
  neighbourhood: z.string(),
  address: z.string(),
  district: z.string(),
  sector: z.string().optional(),
  /** Land title number, e.g. 1/02/05/03/1234. */
  upi: z.string().optional(),
  amenities: z.array(z.string()).optional(),
  /** Overrides the landlord's default commission for this property (basis points). */
  commissionBps: z.number().int().min(0).max(3000).optional(),
  description: z.string(),
  photos: z.array(z.string()),
  salePrice: Money.optional(),
  status: z.enum(["active", "archived"]),
});
export type Property = z.infer<typeof Property>;

export const UnitType = z.enum(["studio", "1-bed", "2-bed", "3-bed", "house", "office", "shop"]);
export const Unit = Base.extend({
  propertyId: Id,
  label: z.string(),
  type: UnitType,
  floor: z.number().int(),
  sizeSqm: z.number().int().positive(),
  rent: Money.positive(),
  /** Occupancy is derived from leases; this only marks units that can't be let. */
  hold: z.enum(["maintenance", "reserved"]).optional(),
});
export type Unit = z.infer<typeof Unit>;

export const Tenant = Base.extend({
  slug: Slug,
  name: z.string(),
  kind: z.enum(["person", "company"]),
  contact: Contact,
  idNumber: z.string().optional(),
  tin: Tin.optional(),
});
export type Tenant = z.infer<typeof Tenant>;

export const RentFrequency = z.enum(["monthly", "quarterly", "yearly"]);
export type RentFrequency = z.infer<typeof RentFrequency>;
export const Lease = Base.extend({
  ref: Ref,
  unitId: Id,
  tenantId: Id,
  start: IsoDate,
  end: IsoDate,
  rent: Money.positive(),
  frequency: RentFrequency,
  deposit: Money.nonnegative(),
  dueDay: z.number().int().min(1).max(28),
  status: z.enum(["draft", "active", "ended", "terminated"]),
  renewalOf: Id.optional(),
  contractId: Id.optional(),
  serviceCharge: Money.nonnegative().optional(),
  /** Late fee rule for this lease; defaults to the company rule (rules.ts). */
  lateFee: z.object({ bps: z.number().int().min(100).max(2000), afterDays: z.number().int().min(1).max(60) }).optional(),
  renewalReminderDays: z.number().int().min(0).max(180).optional(),
  notes: z.string().max(300).optional(),
  moveIn: z.object({ date: IsoDate, electricity: z.string().optional(), water: z.string().optional(), keys: z.number().int().min(0), checklist: z.array(z.string()) }).optional(),
  /** Notice to leave: the lease ends early on moveOut. */
  notice: z.object({ givenOn: IsoDate, moveOut: IsoDate, reason: z.string(), by: z.enum(["tenant", "landlord"]) }).optional(),
});
export type Lease = z.infer<typeof Lease>;

/** One rent charge. Status (paid/partial/overdue) is derived from payments. */
export const RentInvoice = Base.extend({
  ref: Ref,
  leaseId: Id,
  period: Period,
  amount: Money.positive(),
  dueDate: IsoDate,
  kind: z.enum(["rent", "late-fee", "deposit", "service-charge", "utility", "extra"]),
});
export type RentInvoice = z.infer<typeof RentInvoice>;

export const RentPayment = Base.extend({
  ref: Ref,
  leaseId: Id,
  rentInvoiceId: Id,
  amount: Money.positive(),
  method: PaymentMethod,
  paidAt: IsoDateTime,
  reference: z.string(),
  transactionId: Id.optional(),
  payerPhone: z.string().optional(),
  note: z.string().max(200).optional(),
});
export type RentPayment = z.infer<typeof RentPayment>;

export const Commission = Base.extend({
  ref: Ref,
  /** Rent commissions belong to a landlord; sale commissions may come from any seller. */
  landlordId: Id.optional(),
  propertyId: Id.optional(),
  source: z.enum(["rent", "sale"]),
  sourceId: Id,
  period: Period,
  basis: Money,
  rateBps: z.number().int(),
  amount: Money,
  status: z.enum(["earned", "paid"]),
  /** Correction waiting for approval (S18 Adjust); applied to `amount` when approved. */
  pendingAdjustment: z
    .object({ amount: Money.nonnegative(), reason: z.string().min(5).max(300), byId: Id, at: IsoDateTime })
    .optional(),
  receivedAt: IsoDate.optional(),
  transactionId: Id.optional(),
});
export type Commission = z.infer<typeof Commission>;

export const Payout = Base.extend({
  ref: Ref,
  landlordId: Id,
  period: Period,
  gross: Money,
  commission: Money,
  deductions: Money,
  net: Money,
  status: z.enum(["pending-approval", "approved", "rejected", "paid"]),
  /** Carry-over from earlier periods included in net (negative = landlord owed PEC). */
  carried: Money.optional(),
  method: z.enum(["bank", "momo"]).optional(),
  note: z.string().max(200).optional(),
  paidAt: IsoDateTime.optional(),
  transactionId: Id.optional(),
});
export type Payout = z.infer<typeof Payout>;

export const MaintenanceTicket = Base.extend({
  ref: Ref,
  propertyId: Id,
  unitId: Id.optional(),
  title: z.string(),
  description: z.string(),
  category: z.enum(["plumbing", "electrical", "security", "appliance", "painting", "doors", "structural", "cleaning", "other"]).optional(),
  priority: z.enum(["low", "medium", "high", "urgent"]),
  status: z.enum(["open", "assigned", "in-progress", "done", "cancelled"]),
  assigneeId: Id.optional(),
  vendor: z.string().optional(),
  /** Estimate before work; over the maintenance limit it needs a requisition. */
  estCost: Money.optional(),
  cost: Money.optional(),
  /** Who bears the actual cost: landlord (deducted on the statement), tenant or PEC. */
  chargeTo: z.enum(["landlord", "tenant", "pec"]).optional(),
  dueAt: IsoDate.optional(),
  reportedBy: z.string().optional(),
  photos: z.array(z.string()).optional(),
  requisitionId: Id.optional(),
  billId: Id.optional(),
  reportedAt: IsoDateTime,
  resolvedAt: IsoDateTime.optional(),
});
export type MaintenanceTicket = z.infer<typeof MaintenanceTicket>;

export const DealStage = z.enum(["listed", "offer", "under-contract", "completed", "withdrawn"]);
export type DealStage = z.infer<typeof DealStage>;
export const Deal = Base.extend({
  ref: Ref,
  /** Set when the sale is of a property PEC manages. */
  propertyId: Id.optional(),
  title: z.string(),
  kind: z.enum(["plot", "house", "apartment", "commercial"]),
  location: z.string(),
  upi: z.string().optional(),
  sizeSqm: z.number().int().positive().optional(),
  seller: z.string(),
  photo: z.string().optional(),
  stage: DealStage,
  stageEnteredAt: IsoDate,
  /** Asking price. */
  price: Money.positive(),
  commissionBps: z.number().int(),
  buyer: z.string().optional(),
  buyerContact: Contact.optional(),
  offer: z.object({ amount: Money.positive(), expiresOn: IsoDate, counter: z.boolean().optional() }).optional(),
  agreedPrice: Money.optional(),
  agreementDocument: z.string().optional(),
  /** Paid by the buyer so far (held by the notary/seller, tracked here). */
  paid: Money.nonnegative(),
  viewings: z.number().int().nonnegative(),
  ownerId: Id,
  expectedCloseDate: IsoDate,
  closedAt: IsoDate.optional(),
  titleTransferOn: IsoDate.optional(),
  withdrawnReason: z.string().optional(),
});
export type Deal = z.infer<typeof Deal>;
