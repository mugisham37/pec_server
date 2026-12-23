import { parties } from './parties.js';
import { sql } from 'drizzle-orm';
import { date, index, integer, jsonb, snakeCase, text, unique, uniqueIndex, uuid } from 'drizzle-orm/pg-core';
import { Commission, Deal, DealStage, Lease, MaintenanceTicket, Payout, Property, PropertyType, RentFrequency, RentInvoice, Tenant, Unit, UnitType } from '../../domain/real-estate.js';
import { enumOf, base, departmentEnum, indexes, money, paymentMethodEnum, ts } from './common.js';
import { locations } from './locations.js';
import { bills, transactions } from './finance.js';
import { users } from './identity.js';
import { requisitions } from './operations.js';

export const realEstate = snakeCase.schema('real_estate');
export const propertyType = enumOf('property_type', PropertyType.options);
export const propertyStatus = enumOf('property_status', Property.shape.status.options);
export const unitType = enumOf('unit_type', UnitType.options);
export const unitHold = enumOf('unit_hold', Unit.shape.hold.unwrap().options);
export const tenantKind = enumOf('tenant_kind', Tenant.shape.kind.options);
export const rentFrequency = enumOf('rent_frequency', RentFrequency.options);
export const leaseStatus = enumOf('lease_status', Lease.shape.status.options);
export const rentInvoiceKind = enumOf('rent_invoice_kind', RentInvoice.shape.kind.options);
export const commissionSource = enumOf('commission_source', Commission.shape.source.options);
export const commissionStatus = enumOf('commission_status', Commission.shape.status.options);
export const adjustmentStatus = enumOf('adjustment_status', ['pending', 'approved', 'rejected']);
export const payoutStatus = enumOf('payout_status', Payout.shape.status.options);
export const ticketCategory = enumOf('maintenance_category', MaintenanceTicket.shape.category.unwrap().options);
export const ticketPriority = enumOf('maintenance_priority', MaintenanceTicket.shape.priority.options);
export const ticketStatus = enumOf('maintenance_status', MaintenanceTicket.shape.status.options);
export const chargeTo = enumOf('charge_to', MaintenanceTicket.shape.chargeTo.unwrap().options);
export const dealKind = enumOf('deal_kind', Deal.shape.kind.options);
export const dealStage = enumOf('deal_stage', DealStage.options);

export const landlords = realEstate.table(
  'landlords',
  { ...base(), slug: text().notNull(), name: text().notNull(), contact: jsonb().notNull().default({}), tin: text(), commissionBps: integer().notNull(), paymentDay: integer().notNull(), bank: jsonb().notNull(), partyId: uuid().references(() => parties.id) },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug)],
);

export const properties = realEstate.table(
  'properties',
  {
    ...base(),
    slug: text().notNull(),
    name: text().notNull(),
    landlordId: uuid().notNull().references(() => landlords.id),
    departmentId: departmentEnum().notNull().default('real-estate'),
    type: propertyType().notNull(),
    neighbourhood: text().notNull(),
    address: text().notNull(),
    district: text().notNull(),
    sector: text(),
    upi: text(),
    amenities: text().array(),
    commissionBps: integer(),
    description: text().notNull().default(''),
    photos: text().array().notNull().default(sql`'{}'`),
    salePrice: money(),
    status: propertyStatus().notNull().default('active'),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug), uniqueIndex('properties_company_upi_idx').on(t.companyId, t.upi).where(sql`upi is not null`)],
);

export const units = realEstate.table(
  'units',
  { ...base(), propertyId: uuid().notNull().references(() => properties.id), label: text().notNull(), type: unitType().notNull(), floor: integer().notNull(), sizeSqm: integer().notNull(), rent: money().notNull(), hold: unitHold(), deletedAt: ts(), locationId: uuid().references(() => locations.id) },
  // Soft delete (for undo): a removed label can be used again.
  (t) => [...indexes(t), uniqueIndex('units_property_label_idx').on(t.propertyId, t.label).where(sql`deleted_at is null`)],
);

export const tenants = realEstate.table(
  'tenants',
  {
    ...base(),
    slug: text().notNull(),
    name: text().notNull(),
    kind: tenantKind().notNull(),
    email: text(),
    // PII: encrypted value + HMAC blind index for exact lookup.
    phoneEnc: text(),
    phoneBidx: text(),
    idNumberEnc: text(),
    idNumberBidx: text(),
    tin: text(),
    partyId: uuid().references(() => parties.id),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.slug), index().on(t.companyId, t.phoneBidx), index().on(t.companyId, t.idNumberBidx)],
);

export const leases = realEstate.table(
  'leases',
  {
    ...base(),
    ref: text().notNull(),
    unitId: uuid().notNull().references(() => units.id),
    tenantId: uuid().notNull().references(() => tenants.id),
    start: date().notNull(),
    end: date().notNull(),
    rent: money().notNull(),
    frequency: rentFrequency().notNull(),
    deposit: money().notNull().default(0n),
    dueDay: integer().notNull(),
    status: leaseStatus().notNull().default('draft'),
    renewalOfId: uuid(),
    contractId: uuid(),
    serviceCharge: money(),
    lateFee: jsonb(),
    renewalReminderDays: integer(),
    notes: text(),
    moveIn: jsonb(),
    notice: jsonb(),
    lastReminderAt: ts(),
    /** escalation, currency (USD), guarantor, extras, break clause, notice days, document id. */
    terms: jsonb(),
  },
  // A unit may hold several active leases (current + signed renewal); overlap is checked under a unit row lock.
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const rentInvoices = realEstate.table(
  'rent_invoices',
  { ...base(), ref: text().notNull(), leaseId: uuid().notNull().references(() => leases.id), period: text().notNull(), amount: money().notNull(), dueDate: date().notNull(), kind: rentInvoiceKind().notNull(), cancelledAt: ts(), description: text(), fx: jsonb() },
  // One late fee / rent charge per lease and period.
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), unique().on(t.leaseId, t.period, t.kind), index().on(t.companyId, t.period), index().on(t.companyId, t.dueDate)],
);

export const rentPayments = realEstate.table(
  'rent_payments',
  {
    ...base(),
    /** Shared by the lines of one receipt, so unique only together with the invoice. */
    ref: text().notNull(),
    leaseId: uuid().notNull().references(() => leases.id),
    rentInvoiceId: uuid().notNull().references(() => rentInvoices.id),
    amount: money().notNull(),
    method: paymentMethodEnum().notNull(),
    paidAt: ts().notNull(),
    reference: text().notNull(),
    transactionId: uuid().references(() => transactions.id),
    payerPhone: text(),
    note: text(),
    reversedAt: ts(),
    reverseReason: text(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref, t.rentInvoiceId), index().on(t.companyId, t.paidAt)],
);

export const commissions = realEstate.table(
  'commissions',
  {
    ...base(),
    ref: text().notNull(),
    landlordId: uuid().references(() => landlords.id),
    propertyId: uuid().references(() => properties.id),
    source: commissionSource().notNull(),
    sourceId: uuid().notNull(),
    period: text().notNull(),
    basis: money().notNull(),
    rateBps: integer().notNull(),
    amount: money().notNull(),
    status: commissionStatus().notNull().default('earned'),
    receivedAt: date(),
    transactionId: uuid().references(() => transactions.id),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const commissionRates = realEstate.table(
  'commission_rates',
  { ...base(), landlordId: uuid().references(() => landlords.id), propertyId: uuid().references(() => properties.id), source: commissionSource().notNull(), /** null on a property = follows the landlord default. */ rateBps: integer(), effectiveFrom: date().notNull() },
  (t) => indexes(t),
);

export const commissionAdjustments = realEstate.table(
  'commission_adjustments',
  { ...base(), commissionId: uuid().notNull().references(() => commissions.id), amount: money().notNull(), reason: text().notNull(), requestedById: uuid().notNull().references(() => users.id), status: adjustmentStatus().notNull().default('pending') },
  (t) => [...indexes(t), uniqueIndex('commission_adjustments_one_pending_idx').on(t.commissionId).where(sql`status = 'pending'`)],
);

export const payouts = realEstate.table(
  'payouts',
  {
    ...base(),
    ref: text().notNull(),
    landlordId: uuid().notNull().references(() => landlords.id),
    period: text().notNull(),
    gross: money().notNull(),
    commission: money().notNull(),
    deductions: money().notNull(),
    net: money().notNull(),
    carried: money(),
    status: payoutStatus().notNull().default('pending-approval'),
    method: text(),
    note: text(),
    paidAt: ts(),
    transactionId: uuid().references(() => transactions.id),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref), uniqueIndex('payouts_one_open_idx').on(t.landlordId, t.period).where(sql`status in ('pending-approval', 'approved')`)],
);

export const maintenanceTickets = realEstate.table(
  'maintenance_tickets',
  {
    ...base(),
    ref: text().notNull(),
    propertyId: uuid().notNull().references(() => properties.id),
    unitId: uuid().references(() => units.id),
    title: text().notNull(),
    description: text().notNull(),
    category: ticketCategory(),
    priority: ticketPriority().notNull(),
    status: ticketStatus().notNull().default('open'),
    assigneeId: uuid().references(() => users.id),
    vendor: text(),
    estCost: money(),
    cost: money(),
    chargeTo: chargeTo(),
    dueAt: date(),
    reportedBy: text(),
    photos: text().array(),
    requisitionId: uuid().references(() => requisitions.id),
    billId: uuid().references(() => bills.id),
    workItemId: uuid(),
    /** {patch, at, byId}: what the last assign/move changed, for a short undo window. */
    undo: jsonb(),
    reportedAt: ts().notNull(),
    resolvedAt: ts(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const deals = realEstate.table(
  'deals',
  {
    ...base(),
    ref: text().notNull(),
    propertyId: uuid().references(() => properties.id),
    title: text().notNull(),
    kind: dealKind().notNull(),
    location: text().notNull(),
    upi: text(),
    sizeSqm: integer(),
    seller: text().notNull(),
    photo: text(),
    stage: dealStage().notNull().default('listed'),
    stageEnteredAt: date().notNull(),
    price: money().notNull(),
    commissionBps: integer().notNull(),
    buyer: text(),
    buyerContact: jsonb(),
    offer: jsonb(),
    agreedPrice: money(),
    agreementDocument: text(),
    paid: money().notNull().default(0n),
    viewings: integer().notNull().default(0),
    ownerId: uuid().notNull().references(() => users.id),
    expectedCloseDate: date().notNull(),
    closedAt: date(),
    titleTransferOn: date(),
    withdrawnReason: text(),
  },
  (t) => [...indexes(t), unique().on(t.companyId, t.ref)],
);

export const dealPayments = realEstate.table(
  'deal_payments',
  { ...base(), dealId: uuid().notNull().references(() => deals.id), amount: money().notNull(), method: paymentMethodEnum().notNull(), paidAt: ts().notNull(), reference: text().notNull(), transactionId: uuid().references(() => transactions.id) },
  (t) => indexes(t),
);
