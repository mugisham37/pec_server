/**
 * Six months of generated activity (from booksStart), as in pec_web/src/data/seed: rent, payouts,
 * past events and ticket sales, orders and restocks, running costs, document records.
 * Deterministic for a given run day; runs inside the demo seed's transaction, so its guard covers it.
 * All money goes through LedgerService; no month is closed.
 */
import { type INestApplicationContext, type Type } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import {
  addDays,
  addMonths,
  at,
  daysBetween,
  lastPeriods,
  periodEnd,
} from '../../domain/dates.js';
import { PartiesService } from '../../ecommerce/parties.service.js';
import { invoiceSplit } from '../../ecommerce/ecommerce.rules.js';
import { splitVat, ticketCode } from '../../events/events.rules.js';
import {
  BillsService,
  billTotal,
  type BillInput,
} from '../../finance/bills/bills.service.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import { LeasesService } from '../../real-estate/leases.service.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { uuidv7 } from '../../shared/ids.js';
import { NumberingService } from '../../shared/numbering/numbering.service.js';
import type { Tx } from '../database.module.js';
import {
  accountBalances,
  bills,
  checkIns,
  contracts,
  documentLinks,
  documents,
  eventBudgetLines,
  events,
  landlords,
  leases,
  orderLines,
  orders,
  payouts,
  products,
  properties,
  purchaseOrderLines,
  purchaseOrders,
  rentInvoices,
  rentPayments,
  stockMovements,
  suppliers,
  tenants,
  tickets,
  ticketSales,
  ticketTypes,
  units,
  variants,
} from '../schema/index.js';

/** mulberry32, as the web demo: identical draws on every run. */
function createRng(seed: number) {
  let a = seed >>> 0;
  const next = () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), a | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
  const int = (min: number, max: number) =>
    min + Math.floor(next() * (max - min + 1));
  return {
    next,
    int,
    chance: (p: number) => next() < p,
    pick: <T>(xs: readonly T[]): T => xs[Math.floor(next() * xs.length)]!,
  };
}

const FIRST = [
  'Jean',
  'Claudine',
  'Eric',
  'Grace',
  'Patrick',
  'Alice',
  'Ange',
  'Diane',
  'Olivier',
  'Aline',
  'Emmanuel',
  'Josiane',
  'Kevin',
  'Yvonne',
  'Didier',
  'Fabrice',
  'Sandrine',
  'Theogene',
  'Divine',
  'Samuel',
];
const LAST = [
  'Uwase',
  'Mugisha',
  'Ingabire',
  'Habimana',
  'Mukamana',
  'Niyonzima',
  'Uwimana',
  'Ndayisaba',
  'Kamanzi',
  'Nshimiyimana',
  'Umutoni',
  'Iradukunda',
  'Nsengimana',
  'Mutesi',
  'Bizimana',
  'Gasana',
];
const AREAS = [
  'Kacyiru',
  'Kimihurura',
  'Remera',
  'Kicukiro',
  'Gisozi',
  'Nyarugenge',
  'Kanombe',
  'Kibagabaga',
];

type Method = 'momo' | 'airtel' | 'bank' | 'card' | 'cash';
const METHODS: Method[] = [
  'momo',
  'momo',
  'momo',
  'momo',
  'airtel',
  'card',
  'bank',
  'cash',
];

/** Past events: [name, type, venue, days ago, time, capacity, sold share, [category, price, quantity]]. */
const PAST_EVENTS = [
  [
    'Rwanda Fashion Week',
    'festival',
    'Intare Arena',
    150,
    '18:00',
    500,
    0.86,
    [
      ['Regular', 10_000, 380],
      ['VIP', 30_000, 120],
    ],
  ],
  [
    'BK Arena Gospel Night',
    'concert',
    'BK Arena',
    128,
    '17:00',
    700,
    0.92,
    [
      ['Regular', 5_000, 550],
      ['VIP', 20_000, 150],
    ],
  ],
  [
    'Kigali Tech Summit',
    'conference',
    'Kigali Convention Centre',
    102,
    '08:30',
    400,
    0.81,
    [
      ['Delegate', 50_000, 340],
      ['Startup pass', 20_000, 60],
    ],
  ],
  [
    'Inzozi Comedy Night',
    'concert',
    'Camp Kigali',
    79,
    '19:00',
    450,
    0.95,
    [
      ['Regular', 8_000, 350],
      ['VIP', 25_000, 100],
    ],
  ],
  [
    'Kigali Fitness Fest',
    'sport',
    'Intare Arena',
    44,
    '07:00',
    400,
    0.62,
    [
      ['Runner', 5_000, 350],
      ['Family pack', 15_000, 50],
    ],
  ],
  [
    'Kigali Food Festival',
    'festival',
    'Camp Kigali',
    7,
    '11:00',
    600,
    0.88,
    [
      ['Day pass', 5_000, 450],
      ['Tasting pass', 15_000, 150],
    ],
  ],
] as const;

type Who = <T>(
  name: string,
  fn: (user: SessionUser) => Promise<T>,
) => Promise<T>;
export type HistoryContext = {
  tx: Tx;
  companyId: string;
  as: Who;
  userId: (name: string) => string;
  accountIds: Map<string, string>;
  booksStart: string;
};

export async function history(
  app: INestApplicationContext,
  { tx, companyId, as, userId, accountIds, booksStart }: HistoryContext,
) {
  const get = <T>(type: Type<T>) => app.get<T>(type, { strict: false });
  const ledger = get(LedgerService);
  const numbering = get(NumberingService);
  const rng = createRng(20261221);
  const today = get(Clock).today();
  const nextRef = (kind: Parameters<NumberingService['next']>[2]) =>
    numbering.next(tx, companyId, kind);
  const when = (date: string, time = '12:00') => new Date(at(date, time));
  const months = lastPeriods(7, today).slice(0, 6); // the six full months before this one
  const person = () => `${rng.pick(FIRST)} ${rng.pick(LAST)}`;
  const phone = () => `078${rng.int(0, 9)}${rng.int(100_000, 999_999)}`;
  const accountOf = (method: Method) =>
    accountIds.get(
      {
        momo: 'mtn',
        airtel: 'airtel',
        card: 'equity',
        cash: 'petty',
        bank: 'bk',
      }[method],
    )!;
  const counts = {
    tenants: 0,
    rentPayments: 0,
    payouts: 0,
    events: 0,
    ticketSales: 0,
    tickets: 0,
    customers: 0,
    orders: 0,
    purchaseOrders: 0,
    bills: 0,
    documents: 0,
  };

  /** Money in or out; overdraft allowed because these are facts that already happened. */
  const money = (
    name: string,
    m: Omit<Parameters<LedgerService['moveMoney']>[1], 'allowOverdraft'>,
  ) => as(name, () => ledger.moveMoney(tx, { ...m, allowOverdraft: true }));
  const vatLines = (
    name: string,
    date: string,
    memo: string,
    source: { type: string; id: string },
    departmentId: 'events' | 'ecommerce',
    income: string,
    vat: bigint,
  ) =>
    as(name, () =>
      ledger.post(tx, {
        date,
        memo: `VAT · ${memo}`,
        source,
        lines: [
          { account: income, debit: vat, departmentId },
          { account: LEDGER.vat, credit: vat, departmentId },
        ],
      }),
    );

  // --- Real estate: fill most vacant units, then pay the past months' rent and the landlords. ---
  const re = 'Jean Bosco Habimana';
  const allUnits = await tx.select().from(units);
  const taken = new Set(
    (await tx.select({ unitId: leases.unitId }).from(leases)).map(
      (l) => l.unitId,
    ),
  );
  await as(re, async (user) => {
    const service = get(LeasesService);
    for (const unit of allUnits.sort(
      (a, b) =>
        a.propertyId.localeCompare(b.propertyId) ||
        a.label.localeCompare(b.label),
    )) {
      if (taken.has(unit.id) || !rng.chance(0.8)) continue;
      const tenant = await service.createTenant(user, {
        name: person(),
        kind: 'person',
        phone: `+25${phone()}`,
      });
      const { lease } = await service.importLease(user, {
        unitId: unit.id,
        tenantId: tenant.id,
        start: booksStart,
        months: 24,
        rent: unit.rent,
        frequency: 'monthly',
        deposit: unit.rent,
        dueDay: 5,
      });
      counts.tenants++;
      // Current month: most have paid once rent is due.
      if (today.slice(8) >= '05' && rng.chance(0.85)) {
        const method = rng.pick(['bank', 'momo'] as const);
        await service.pay(user, lease.ref, {
          amount: unit.rent,
          method,
          accountId: accountOf(method),
          reference: `FT${rng.int(10_000_000, 99_999_999)}`,
          date: today,
        });
        counts.rentPayments++;
      }
    }
  });

  const rentRoll = await tx
    .select({
      lease: leases,
      unit: units,
      property: properties,
      tenant: tenants,
    })
    .from(leases)
    .innerJoin(units, eq(units.id, leases.unitId))
    .innerJoin(properties, eq(properties.id, units.propertyId))
    .innerJoin(tenants, eq(tenants.id, leases.tenantId))
    .orderBy(leases.ref);
  const owners = await tx.select().from(landlords).orderBy(landlords.name);
  for (const [i, period] of months.entries()) {
    const collected = new Map<string, bigint>();
    for (const { lease, unit, property, tenant } of rentRoll) {
      const due = `${period}-05`;
      const rentInvoiceId = uuidv7();
      await tx
        .insert(rentInvoices)
        .values({
          id: rentInvoiceId,
          companyId,
          createdBy: userId(re),
          ref: await nextRef('rent-invoice'),
          leaseId: lease.id,
          period,
          amount: lease.rent,
          dueDate: due,
          kind: 'rent',
          createdAt: when(`${period}-01`),
        });
      if (i === months.length - 1 && rng.chance(0.05)) continue; // arrears
      const paidOn = addDays(due, rng.int(-3, 12));
      const date = paidOn < booksStart ? booksStart : paidOn;
      const method = rng.pick([
        'bank',
        'bank',
        'momo',
        'momo',
        'airtel',
      ] as const);
      const id = uuidv7();
      const ref = await nextRef('rent-payment');
      const reference = `${method === 'bank' ? 'FT' : 'MP'}${rng.int(10_000_000, 99_999_999)}`;
      const moved = await money(re, {
        accountId: accountOf(method),
        amount: lease.rent,
        direction: 'in',
        ledgerCode: LEDGER.rent,
        departmentId: 'real-estate',
        date,
        memo: `Rent ${ref} – ${unit.label}`,
        source: { type: 'rent-payment', id, ref },
        counterparty: tenant.name,
        reference,
        method,
      });
      await tx
        .insert(rentPayments)
        .values({
          id,
          companyId,
          createdBy: userId(re),
          ref,
          leaseId: lease.id,
          rentInvoiceId,
          amount: lease.rent,
          method,
          paidAt: when(date),
          reference,
          transactionId: moved.transactionId,
          createdAt: when(date),
        });
      counts.rentPayments++;
      collected.set(
        property.landlordId,
        (collected.get(property.landlordId) ?? 0n) + lease.rent,
      );
    }
    const payDay = `${addMonths(`${period}-01`, 1).slice(0, 7)}-10`;
    if (payDay > today) continue;
    for (const landlord of owners) {
      const gross = collected.get(landlord.id);
      if (!gross) continue;
      // Same rounding as real-estate/views.ts commissionOn, so the statement shows nothing left over.
      const commission =
        (gross * BigInt(landlord.commissionBps) + 5000n) / 10_000n;
      const id = uuidv7();
      const ref = await nextRef('payout');
      const moved = await money('Diane Kamanzi', {
        accountId: accountIds.get('bk')!,
        amount: gross - commission,
        direction: 'out',
        ledgerCode: LEDGER.payouts,
        departmentId: 'real-estate',
        partyId: landlord.id,
        date: payDay,
        memo: `Payout ${ref} – ${period}`,
        source: { type: 'payout', id, ref },
        counterparty: landlord.name,
        reference: ref,
        method: 'bank',
      });
      await tx
        .insert(payouts)
        .values({
          id,
          companyId,
          createdBy: userId(re),
          ref,
          landlordId: landlord.id,
          period,
          gross,
          commission,
          deductions: 0n,
          net: gross - commission,
          status: 'paid',
          method: 'bank',
          paidAt: when(payDay),
          transactionId: moved.transactionId,
          createdAt: when(payDay),
        });
      counts.payouts++;
    }
  }

  // --- Bills: event costs and company running costs. ---
  const billing = get(BillsService);
  const billIds: { id: string; ref: string; name: string }[] = [];
  /** Booked on the bill date; paid on the due date when that has passed. */
  const bill = (name: string, input: Omit<BillInput, 'supplierRef'>) =>
    as(name, async () => {
      const row = await billing.createApproved(tx, {
        ...input,
        supplierRef: `INV-${String(1000 + counts.bills++)}`,
        capturedFrom: 'upload',
      });
      billIds.push({ id: row.id, ref: row.ref, name: input.supplierName });
      if (input.dueDate < today) {
        const moved = await money('Jeanne Uwamahoro', {
          accountId: accountIds.get('bk')!,
          amount: billTotal(row),
          direction: 'out',
          ledgerCode: LEDGER.payable,
          category: row.ledgerCode,
          departmentId: row.departmentId,
          date: input.dueDate,
          memo: row.description,
          source: { type: 'bill', id: row.id, ref: row.ref },
          counterparty: row.supplierName,
          reference: row.ref,
        });
        await tx
          .update(bills)
          .set({
            status: 'paid',
            paidAt: input.dueDate,
            transactionId: moved.transactionId,
          })
          .where(eq(bills.id, row.id));
      }
      return row;
    });
  const vatOf = (net: bigint) => (net * 18n + 50n) / 100n;

  // --- Events: past ones with sales, tickets, check-ins, budget and costs. ---
  const ev = 'Eric Habimana';
  /** Paid orders for `share` of each category; `doorsAt` (past events) also checks most holders in. */
  const sell = async (event: { id: string; name: string; gates: string[] }, categories: (typeof ticketTypes.$inferSelect)[], share: number, from: string, to: string, doorsAt?: Date) => {
    const eventId = event.id;
    // shortcut: one settlement per sale day and method instead of one transaction per order.
    const settlements = new Map<string, { date: string; method: Method; total: bigint; sales: (typeof ticketSales.$inferInsert)[] }>();
    const issued: (typeof tickets.$inferInsert)[] = [];
    const scans: (typeof checkIns.$inferInsert)[] = [];
    for (const category of categories) {
      for (let left = Math.round(category.quantity * share); left > 0; ) {
        const qty = Math.min(left, rng.int(1, 6));
        left -= qty;
        const day = addDays(from, rng.int(0, Math.max(0, daysBetween(from, to))));
        const method = rng.pick(METHODS);
        const id = uuidv7();
        const ref = await nextRef('ticket');
        const buyer = person();
        const total = category.price * BigInt(qty);
        const key = `${day}:${method}`;
        const s = settlements.get(key) ?? { date: day, method, total: 0n, sales: [] };
        settlements.set(key, s);
        s.total += total;
        s.sales.push({ id, companyId, createdBy: userId(ev), ref, eventId, ticketTypeId: category.id, qty, total, method, channel: 'online', orderRef: ref, accountId: accountOf(method), buyerName: buyer, buyerPhone: phone(), soldAt: when(day), sellerId: userId(ev), status: 'paid', createdAt: when(day) });
        for (let n = 0; n < qty; n++) {
          const ticketId = uuidv7();
          const attended = !!doorsAt && rng.chance(0.88);
          issued.push({ id: ticketId, companyId, createdBy: userId(ev), code: `${ticketCode(event.name).slice(0, 2)}-${ref}-${n + 1}`, saleId: id, ticketTypeId: category.id, eventId, holder: buyer, status: attended ? 'used' : 'valid', createdAt: when(day) });
          if (attended) scans.push({ companyId, createdBy: userId(ev), ticketId, eventId, at: new Date(doorsAt.getTime() + rng.int(-45, 90) * 60_000), gate: rng.pick(event.gates), deviceId: 'seed-scanner', staffId: userId('Aline Mukamana') });
        }
        counts.ticketSales++;
      }
    }
    for (const s of settlements.values()) {
      const source = { type: 'ticket-sale', id: s.sales[0]!.id!, ref: s.sales[0]!.ref };
      const memo = `Ticket sales – ${event.name}`;
      const moved = await money(ev, { accountId: accountOf(s.method), amount: s.total, direction: 'in', ledgerCode: LEDGER.tickets, departmentId: 'events', date: s.date, memo, source, counterparty: 'Ticket buyers', method: s.method });
      await vatLines(ev, s.date, memo, source, 'events', LEDGER.tickets, splitVat(s.total).vat);
      await tx.insert(ticketSales).values(s.sales.map((row) => ({ ...row, transactionId: moved.transactionId })));
    }
    for (let n = 0; n < issued.length; n += 500) await tx.insert(tickets).values(issued.slice(n, n + 500));
    for (let n = 0; n < scans.length; n += 500) await tx.insert(checkIns).values(scans.slice(n, n + 500));
    counts.tickets += issued.length;
  };

  // Upcoming published events have already sold part of their tickets.
  for (const event of await tx.select().from(events).where(eq(events.status, 'on-sale')).orderBy(events.name)) {
    const categories = await tx.select().from(ticketTypes).where(eq(ticketTypes.eventId, event.id)).orderBy(ticketTypes.name);
    await sell({ id: event.id, name: event.name, gates: event.gates ?? ['Gate 1'] }, categories, 0.45, addDays(today, -30), addDays(today, -1));
  }

  const eventIds: { id: string; name: string }[] = [];
  for (const [
    name,
    type,
    venue,
    ago,
    time,
    capacity,
    share,
    types,
  ] of PAST_EVENTS) {
    const date = addDays(today, -ago);
    if (date < booksStart) continue;
    const eventId = uuidv7();
    const gates = ['Gate 1', 'Gate 2'];
    await tx.insert(events).values({
      id: eventId,
      companyId,
      createdBy: userId(ev),
      slug: name.toLowerCase().replace(/[^a-z0-9]+/g, '-'),
      ref: await nextRef('event'),
      name,
      type,
      venue,
      description: `${name} at ${venue}, organised by PEC Events.`,
      startsAt: when(date, time),
      endsAt: when(date, '23:30'),
      organizerId: userId(ev),
      team: [userId(ev)],
      capacity,
      expectedAttendance: Math.round(capacity * share),
      gates,
      status: ago > 14 ? 'closed' : 'completed',
      ...(ago > 14 && {
        closedAt: when(addDays(date, 7)),
        closedBy: userId(ev),
      }),
      createdAt: when(booksStart),
    });
    eventIds.push({ id: eventId, name });
    counts.events++;

    const categories = [];
    const salesFrom = addDays(date, -30) < booksStart ? booksStart : addDays(date, -30);
    for (const [label, price, quantity] of types) {
      const [category] = await tx.insert(ticketTypes).values({ companyId, createdBy: userId(ev), eventId, name: label, price: BigInt(price), quantity, salesStart: salesFrom, salesEnd: date, maxPerOrder: 10 }).returning();
      categories.push(category!);
    }
    await sell({ id: eventId, name, gates }, categories, share, salesFrom, addDays(date, -1), when(date, time));

    const gross = types.reduce(
      (sum, [, price, quantity]) => sum + Math.round(price * quantity * share),
      0,
    );
    for (const [category, supplierName, pct, ledgerCode] of [
      ['venue', venue, 18, LEDGER.eventCosts],
      ['production', 'Kigali Sound Pro', 22, LEDGER.eventCosts],
      ['marketing', 'Isano Studio', 9, LEDGER.marketing],
    ] as const) {
      const net = BigInt(Math.round((gross * pct) / 100 / 10_000) * 10_000);
      await tx
        .insert(eventBudgetLines)
        .values({
          companyId,
          createdBy: userId(ev),
          eventId,
          category,
          budgeted: (net * 11n) / 10n,
        });
      const billDate = addDays(date, -2);
      await bill(ev, {
        supplierName,
        departmentId: 'events',
        ledgerCode,
        description: `${category[0]!.toUpperCase()}${category.slice(1)} – ${name}`,
        budgetCategory: category,
        net,
        vat: vatOf(net),
        withholding: 0n,
        billDate,
        dueDate: addDays(billDate, 14),
        sourceType: 'event',
        sourceId: eventId,
      });
    }
  }

  // --- Company running costs and salaries. ---
  for (const period of months) {
    const costs: [string, string, number, string, boolean][] = [
      [
        'Kigali Heights Management',
        LEDGER.officeRent,
        2_200_000,
        'Office rent',
        true,
      ],
      [
        'REG (electricity)',
        LEDGER.utilities,
        rng.int(76, 92) * 5_000,
        'Electricity',
        false,
      ],
      ['WASAC', LEDGER.utilities, rng.int(18, 26) * 5_000, 'Water', false],
      ['Liquid Telecom Rwanda', LEDGER.utilities, 450_000, 'Internet', true],
      ['KK Security Ltd', LEDGER.supplies, 600_000, 'Office security', false],
    ];
    for (const [
      i,
      [supplierName, ledgerCode, amount, label, vatable],
    ] of costs.entries()) {
      const billDate = `${period}-0${3 + i}`;
      const net = BigInt(amount);
      await bill('Jeanne Uwamahoro', {
        supplierName,
        departmentId: 'admin',
        ledgerCode,
        description: `${label} ${period}`,
        net,
        vat: vatable ? vatOf(net) : 0n,
        withholding: supplierName.startsWith('KK') ? (net * 3n) / 100n : 0n,
        billDate,
        dueDate: addDays(billDate, 14),
      });
    }
    const payday = addDays(periodEnd(period), -2);
    // shortcut: gross salaries paid straight from payroll, no PAYE/RSSB split; run them through payroll when that module posts.
    for (const [departmentId, gross] of [
      ['real-estate', 3_400_000n],
      ['events', 2_700_000n],
      ['ecommerce', 2_700_000n],
      ['finance', 1_900_000n],
      ['admin', 1_500_000n],
    ] as const) {
      await money('Liliane Munyaneza', {
        accountId: accountIds.get('bk')!,
        amount: gross,
        direction: 'out',
        ledgerCode: LEDGER.salaries,
        departmentId,
        date: payday,
        memo: `Salaries ${period}`,
        source: { type: 'payroll', id: uuidv7() },
        counterparty: 'Staff payroll',
        method: 'bank',
      });
    }
    for (const key of ['bk', 'equity', 'mtn']) {
      await money('Jeanne Uwamahoro', {
        accountId: accountIds.get(key)!,
        amount: BigInt(rng.int(16, 90) * 500),
        direction: 'out',
        ledgerCode: LEDGER.bankCharges,
        departmentId: 'finance',
        date: periodEnd(period),
        memo: 'Monthly charges',
        source: { type: 'bank-charge', id: uuidv7() },
        counterparty: key === 'mtn' ? 'MTN Rwanda' : 'Bank',
      });
    }
  }

  // --- E-commerce: customers, orders, and restocks that replace what was sold. ---
  const shop = 'Olivier Mugenzi';
  const buyers: { id: string; name: string; area: string }[] = [];
  await as(shop, async (user) => {
    for (let i = 0; i < 74; i++) {
      const name = person();
      const area = rng.pick(AREAS);
      const customer = await get(PartiesService).createCustomer(user, {
        name,
        phone: phone(),
        area,
      });
      buyers.push({ id: customer.id, name, area });
      counts.customers++;
    }
  });
  const catalog = await tx
    .select({
      variantId: variants.id,
      price: products.price,
      cost: products.cost,
      supplierId: products.supplierId,
    })
    .from(variants)
    .innerJoin(products, eq(products.id, variants.productId))
    .orderBy(variants.sku);
  const supplierRows = await tx
    .select()
    .from(suppliers)
    .orderBy(suppliers.name);

  const span = daysBetween(booksStart, addDays(today, -1));
  const orderDays = Array.from({ length: 300 }, () =>
    addDays(
      booksStart,
      Math.min(span, Math.floor((span + 1) * rng.next() ** 0.8)),
    ),
  ).sort();
  const moves: (typeof stockMovements.$inferInsert)[] = [];
  const sold = new Map<string, number>(); // `${period}:${variantId}`
  for (const day of orderDays) {
    const id = uuidv7();
    const ref = await nextRef('order');
    const buyer = rng.pick(buyers);
    const lines = new Map<
      string,
      { item: (typeof catalog)[number]; qty: number }
    >();
    for (let n = rng.pick([1, 1, 1, 2, 2, 3]); n > 0; n--) {
      const item = rng.pick(catalog);
      lines.set(item.variantId, { item, qty: rng.pick([1, 1, 1, 2, 2, 3]) });
    }
    const recent = daysBetween(day, today) <= 4;
    const status = recent
      ? rng.pick([
          'pending',
          'confirmed',
          'processing',
          'dispatched',
          'delivered',
        ] as const)
      : rng.chance(0.05)
        ? 'cancelled'
        : 'delivered';
    const method = rng.pick([
      'momo',
      'momo',
      'momo',
      'airtel',
      'card',
      'bank',
      'cod',
      'cod',
    ] as const);
    const paid =
      status === 'delivered' ||
      (status !== 'cancelled' && status !== 'pending' && method !== 'cod');
    const deliveryFee = BigInt(rng.pick([1_000, 1_500, 2_000]));
    const total = [...lines.values()].reduce(
      (s, l) => s + l.item.price * BigInt(l.qty),
      deliveryFee,
    );
    const placedAt = when(
      day,
      `${String(rng.int(8, 18)).padStart(2, '0')}:${rng.int(10, 59)}`,
    );
    const later = (minutes: number) =>
      new Date(placedAt.getTime() + minutes * 60_000);
    const reached = (...states: string[]) => states.includes(status);
    let transactionId: string | undefined;
    if (paid) {
      const pm: Method = method === 'cod' ? 'cash' : method;
      const source = { type: 'order', id, ref };
      // COD cash is deposited into Equity with the card takings.
      const moved = await money(shop, {
        accountId: accountOf(method === 'cod' ? 'card' : pm),
        amount: total,
        direction: 'in',
        ledgerCode: LEDGER.sales,
        departmentId: 'ecommerce',
        date: day,
        memo: `Order ${ref}`,
        source,
        counterparty: buyer.name,
        method: pm,
      });
      await vatLines(
        shop,
        day,
        `Order ${ref}`,
        source,
        'ecommerce',
        LEDGER.sales,
        invoiceSplit(total).vat,
      );
      transactionId = moved.transactionId;
    }
    await tx.insert(orders).values({
      id,
      companyId,
      createdBy: userId(shop),
      ref,
      customerId: buyer.id,
      deliveryFee,
      status,
      paymentStatus: paid ? 'paid' : 'unpaid',
      paymentMethod: method,
      channel: rng.pick([
        'web',
        'web',
        'whatsapp',
        'instagram',
        'phone',
      ] as const),
      deliveryArea: buyer.area,
      address: `KK ${rng.int(2, 60)} Ave, ${buyer.area}`,
      placedAt,
      createdAt: placedAt,
      reserved: status !== 'cancelled',
      transactionId,
      paidAt: paid ? later(30) : null,
      confirmedAt: reached('confirmed', 'processing', 'dispatched', 'delivered')
        ? later(25)
        : null,
      packedAt: reached('processing', 'dispatched', 'delivered')
        ? later(90)
        : null,
      dispatchedAt: reached('dispatched', 'delivered') ? later(160) : null,
      deliveredAt: reached('delivered') ? later(240) : null,
      riderName: reached('dispatched', 'delivered')
        ? rng.pick(['Didier Gasana', 'Emmanuel Twagira'])
        : null,
    });
    await tx
      .insert(orderLines)
      .values(
        [...lines.values()].map((l) => ({
          companyId,
          createdBy: userId(shop),
          orderId: id,
          variantId: l.item.variantId,
          qty: l.qty,
          unitPrice: l.item.price,
        })),
      );
    if (status !== 'cancelled') {
      for (const { item, qty } of lines.values()) {
        moves.push({
          companyId,
          createdBy: userId(shop),
          variantId: item.variantId,
          qty: -qty,
          reason: 'sale',
          at: placedAt,
          sourceType: 'order',
          sourceId: id,
          byId: userId(shop),
        });
        const key = `${day.slice(0, 7)}:${item.variantId}`;
        sold.set(key, (sold.get(key) ?? 0) + qty);
      }
    }
    counts.orders++;
  }

  // Each month's sales came in on a purchase order at its start, so stock on hand stays the opening count.
  for (const period of lastPeriods(7, today)) {
    for (const supplier of supplierRows) {
      const lines = catalog
        .filter((c) => c.supplierId === supplier.id)
        .map((c) => ({ ...c, qty: sold.get(`${period}:${c.variantId}`) ?? 0 }))
        .filter((l) => l.qty);
      if (!lines.length) continue;
      const received =
        `${period}-01` < booksStart ? booksStart : `${period}-01`;
      const id = uuidv7();
      const net = lines.reduce((s, l) => s + l.cost * BigInt(l.qty), 0n);
      const row = await bill(shop, {
        supplierName: supplier.name,
        supplierId: supplier.id,
        departmentId: 'ecommerce',
        ledgerCode: LEDGER.purchases,
        description: `Stock received – ${supplier.name} ${period}`,
        net,
        vat: vatOf(net),
        withholding: 0n,
        billDate: received,
        dueDate: addDays(received, supplier.paymentTermsDays),
        sourceType: 'purchase-order',
        sourceId: id,
      });
      await tx
        .insert(purchaseOrders)
        .values({
          id,
          companyId,
          createdBy: userId(shop),
          ref: await nextRef('purchase-order'),
          supplierId: supplier.id,
          status: 'received',
          orderedAt: received,
          expectedAt: received,
          receivedAt: received,
          billId: row.id,
          approvedAt: when(received, '08:00'),
          approvedById: userId('Diane Kamanzi'),
          sentAt: when(received, '08:30'),
          createdAt: when(received),
        });
      await tx
        .insert(purchaseOrderLines)
        .values(
          lines.map((l) => ({
            companyId,
            createdBy: userId(shop),
            purchaseOrderId: id,
            variantId: l.variantId,
            qty: l.qty,
            unitCost: l.cost,
            receivedQty: l.qty,
          })),
        );
      moves.push(
        ...lines.map((l) => ({
          companyId,
          createdBy: userId(shop),
          variantId: l.variantId,
          qty: l.qty,
          reason: 'receive' as const,
          at: when(received, '10:00'),
          sourceType: 'purchase-order',
          sourceId: id,
          byId: userId('Yvonne Umutoni'),
        })),
      );
      counts.purchaseOrders++;
    }
  }
  for (let n = 0; n < moves.length; n += 500)
    await tx.insert(stockMovements).values(moves.slice(n, n + 500));

  // --- Document records. shortcut: no file behind them, so downloads fail; upload placeholders when seeding needs storage. ---
  const filed: {
    name: string;
    folder: 'contracts' | 'invoices' | 'events';
    entityType: string;
    entityId: string;
    uploader: string;
  }[] = [
    ...(await tx.select().from(contracts).orderBy(contracts.ref)).map((c) => ({
      name: `${c.ref} – ${c.title}.pdf`,
      folder: 'contracts' as const,
      entityType: 'contract',
      entityId: c.id,
      uploader: 'Patrick Nshuti',
    })),
    ...rentRoll
      .slice(0, 25)
      .map((r) => ({
        name: `Lease ${r.lease.ref} – ${r.tenant.name}.pdf`,
        folder: 'contracts' as const,
        entityType: 'lease',
        entityId: r.lease.id,
        uploader: re,
      })),
    ...billIds
      .slice(-30)
      .map((b) => ({
        name: `${b.ref} – ${b.name}.pdf`,
        folder: 'invoices' as const,
        entityType: 'bill',
        entityId: b.id,
        uploader: 'Jeanne Uwamahoro',
      })),
    ...eventIds.map((e) => ({
      name: `Run sheet – ${e.name}.pdf`,
      folder: 'events' as const,
      entityType: 'event',
      entityId: e.id,
      uploader: ev,
    })),
  ];
  for (const { entityType, entityId, uploader, ...doc } of filed) {
    const id = uuidv7();
    const uploadedAt = when(addDays(today, -rng.int(1, span)));
    await tx
      .insert(documents)
      .values({
        ...doc,
        id,
        companyId,
        createdBy: userId(uploader),
        uploaderId: userId(uploader),
        mime: 'application/pdf',
        sizeBytes: rng.int(40, 900) * 1024,
        storageKey: `${companyId}/seed/${id}`,
        uploadedAt,
        createdAt: uploadedAt,
      });
    await tx
      .insert(documentLinks)
      .values({
        companyId,
        createdBy: userId(uploader),
        documentId: id,
        entityType,
        entityId,
      });
    counts.documents++;
  }
  // History spends more than the opening balances hold: top up any overdrawn account from opening equity so live payments work.
  for (const accountId of new Set(accountIds.values())) {
    const [row] = await tx.select({ balance: accountBalances.balance }).from(accountBalances).where(eq(accountBalances.accountId, accountId));
    if (row && row.balance < 0n) {
      await money('Diane Kamanzi', {
        accountId,
        amount: -row.balance + 50_000_000n,
        direction: 'in',
        ledgerCode: LEDGER.openingEquity,
        date: booksStart,
        memo: 'Opening balance top-up',
        source: { type: 'opening', id: accountId },
      });
    }
  }
  return counts;
}
