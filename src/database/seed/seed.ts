import { PasswordHasher } from '@nestjs/authentication';
import { Logger, type INestApplicationContext, type Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getDrizzleToken } from '@nestjs/drizzle';
import { and, eq } from 'drizzle-orm';
import { ContractsService } from '../../compliance/contracts.service.js';
import { TaxesService } from '../../compliance/taxes.service.js';
import type { Env } from '../../config/env.js';
import { addDays, addMonths } from '../../domain/dates.js';
import { OrdersService } from '../../ecommerce/orders.service.js';
import { PartiesService } from '../../ecommerce/parties.service.js';
import { ProductsService } from '../../ecommerce/products.service.js';
import { EventsService } from '../../events/events.service.js';
import { AccountsService } from '../../finance/accounts/accounts.service.js';
import { RequisitionsService } from '../../operations/requisitions.service.js';
import { CompanyBootstrapService } from '../../org/company-bootstrap.service.js';
import { LeasesService } from '../../real-estate/leases.service.js';
import { PropertiesService } from '../../real-estate/properties.service.js';
import { blindIndex, encrypt } from '../../shared/auth/secrets.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Clock } from '../../shared/clock.js';
import { uuidv7 } from '../../shared/ids.js';
import { CompanyContext } from '../../shared/tenancy.js';
import type { Database } from '../database.module.js';
import { accounts, companies, companyProfile, delegations, departments, platformUsers, users } from '../schema/index.js';
import { TxService } from '../tx.service.js';
import { ACCOUNTS, CONTRACTS, CUSTOMERS, emailOf, EVENTS, LANDLORDS, PEOPLE, PRODUCTS, PROPERTIES, REQUISITIONS, SUPPLIERS, TENANTS } from './demo-data.js';
import { history } from './history.js';

const SLUG = 'pec';
const logger = new Logger('Seed');
const slugOf = (s: string) => s.toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '');

export async function seed(app: INestApplicationContext, owner: { email: string; password: string }, demoPassword: string) {
  const get = <T>(type: Type<T>) => app.get<T>(type, { strict: false });
  const db = app.get<Database>(getDrizzleToken(), { strict: false });
  const hasher = get(PasswordHasher as unknown as Type<PasswordHasher>);
  const piiKey = app.get<ConfigService<Env, true>>(ConfigService, { strict: false }).get('PII_KEY', { infer: true });

  await db.insert(platformUsers).values({ email: owner.email, name: 'Platform owner', role: 'platform-owner', passwordHash: await hasher.hash(owner.password) }).onConflictDoNothing();

  // Company, users and defaults: cross-company, so the raw client (as PlatformService does).
  let [company] = await db.select({ id: companies.id }).from(companies).where(eq(companies.slug, SLUG));
  if (!company) {
    const companyId = uuidv7();
    const passwordHash = await hasher.hash(demoPassword);
    const ids = new Map(PEOPLE.map(([name]) => [name, uuidv7()]));
    const ceo = ids.get('Patrick Nshuti')!;
    const managers = { 'real-estate': 'Jean Bosco Habimana', events: 'Eric Habimana', ecommerce: 'Olivier Mugenzi' } as const;
    await db.transaction(async (tx) => {
      await tx.insert(companies).values({ id: companyId, name: 'PEC Ltd', slug: SLUG, createdBy: ceo });
      await tx.insert(companyProfile).values({ companyId, name: 'PEC Ltd', tin: '108220331', address: 'KG 7 Ave, Kacyiru, Kigali', createdBy: ceo });
      await tx.insert(users).values(
        PEOPLE.map(([name, role, title, departmentId, extra = {}], i) => {
          const phone = `+25078${i % 10}${300 + i * 7}${String(100 + ((i * 37) % 900)).padStart(3, '0')}`;
          const managerName = role === 'ceo' ? undefined : role === 'department-staff' || role === 'door-staff' ? managers[departmentId!] : role === 'accountant' ? 'Diane Kamanzi' : 'Patrick Nshuti';
          return {
            id: ids.get(name)!,
            companyId,
            createdBy: ceo,
            slug: slugOf(name),
            name,
            email: emailOf(name),
            phoneEnc: encrypt(piiKey, phone),
            phoneBidx: blindIndex(piiKey, phone),
            role,
            departmentId,
            title,
            status: extra.status ?? ('active' as const),
            managerId: managerName && ids.get(managerName),
            accessEndsAt: extra.accessEndsAt,
            passwordHash: extra.status === 'invited' ? null : passwordHash,
          };
        }),
      );
      await get(CompanyBootstrapService).provision(tx, companyId, ceo);
      const heads = { ...managers, finance: 'Diane Kamanzi', admin: 'Eric Mugabo' };
      for (const [key, name] of Object.entries(heads)) {
        await tx.update(departments).set({ headId: ids.get(name) }).where(and(eq(departments.companyId, companyId), eq(departments.key, key as keyof typeof heads)));
      }
    });
    company = { id: companyId };
  }

  const [done] = await db.select({ id: accounts.id }).from(accounts).where(eq(accounts.companyId, company.id)).limit(1);
  if (done) return logger.log('Demo company already seeded; nothing to do.');
  await demo(app, company.id);
  logger.log('Seeded the demo company.');
}

/** Business data through the module services, so ledger, numbering, search and audit agree. All or nothing. */
async function demo(app: INestApplicationContext, companyId: string) {
  const get = <T>(type: Type<T>) => app.get<T>(type, { strict: false });
  const today = get(Clock).today();
  const booksStart = addMonths(`${today.slice(0, 7)}-01`, -6);

  await CompanyContext.run({ companyId }, () =>
    get(TxService).withTx(async (tx) => {
      const people = new Map((await tx.select().from(users)).map((u) => [u.name, u]));
      const sessionOf = (name: string): SessionUser => {
        const u = people.get(name)!;
        return { userId: u.id, companyId, role: u.role, departmentId: u.departmentId, permissions: {}, approvalLimit: null, accessEndsAt: null, mfa: true };
      };
      /** Runs `fn` as that person, so audit, numbering and ownership carry their id. */
      const as = <T>(name: string, fn: (user: SessionUser) => Promise<T>) => {
        const user = sessionOf(name);
        return CompanyContext.run({ companyId, userId: user.userId }, () => fn(user));
      };
      const ceo = 'Patrick Nshuti';

      await tx.update(companyProfile).set({ booksStart }).where(eq(companyProfile.companyId, companyId));
      await tx.insert(delegations).values({ companyId, createdBy: people.get('Diane Kamanzi')!.id, fromId: people.get('Diane Kamanzi')!.id, toId: people.get('Jeanne Uwamahoro')!.id, start: addDays(today, 2), end: addDays(today, 13) });

      const accountIds = new Map<string, string>();
      await as('Diane Kamanzi', async () => {
        for (const { key, ...a } of ACCOUNTS) {
          const account = await get(AccountsService).create({ ...a, openingDate: booksStart, ...(a.kind === 'cash' && { custodianId: people.get('Jeanne Uwamahoro')!.id }) });
          accountIds.set(key, account.id);
        }
      });

      await as('Jean Bosco Habimana', async (user) => {
        const properties = get(PropertiesService);
        const leases = get(LeasesService);
        const landlordIds: string[] = [];
        for (const [name, commissionBps, bankName] of LANDLORDS) {
          const kind = /Ltd|Investments|Trust/.test(name) ? ('company' as const) : ('person' as const);
          landlordIds.push((await properties.createLandlord(user, { name, kind, commissionBps, paymentDay: 10, bankName } as Parameters<PropertiesService['createLandlord']>[1])).id);
        }
        const made: { id: string; rent: bigint }[][] = [];
        for (const [i, [name, sector, district, type, count, landlord, rent, street]] of PROPERTIES.entries()) {
          const unitType = type === 'houses' ? 'house' : type === 'offices' ? 'office' : type === 'commercial' ? 'shop' : '2-bed';
          const units = Array.from({ length: count }, (_, n) => ({
            label: type === 'houses' ? `H-${n + 1}` : type === 'offices' ? `O-${n + 1}` : type === 'commercial' ? `Shop ${n + 1}` : `A-${String(n + 1).padStart(2, '0')}`,
            type: unitType as 'house',
            floor: type === 'houses' ? 0 : Math.floor(n / 4),
            sizeSqm: 40 + ((n * 7) % 50),
            rent: BigInt(rent),
          }));
          const upi = `1/0${district === 'Gasabo' ? 2 : district === 'Kicukiro' ? 3 : 1}/0${(i % 9) + 1}/0${(i % 7) + 1}/${1200 + i * 37}`;
          const property = await properties.create(user, { name, type, landlordId: landlordIds[landlord]!, district, sector, street, upi, amenities: [], units });
          made.push(property.units);
        }
        for (const [i, [name, property, unit, paid]] of TENANTS.entries()) {
          const target = made[property]![unit]!;
          const tenant = await leases.createTenant(user, { name, kind: name.endsWith('Ltd') ? 'company' : 'person', phone: `+25078800${String(1000 + i)}` });
          const { lease } = await leases.importLease(user, { unitId: target.id, tenantId: tenant.id, start: booksStart, months: 24, rent: target.rent, frequency: 'monthly', deposit: target.rent * 2n, dueDay: 5 });
          // Rent falls due on the 5th; before that there is nothing to pay.
          if (paid && today.slice(8) >= '05') await leases.pay(user, lease.ref, { amount: target.rent, method: 'bank', accountId: accountIds.get('bk')!, reference: `FT${70_000_000 + i}`, date: today });
        }
      });

      await as('Eric Habimana', async (user) => {
        const events = get(EventsService);
        for (const [name, type, venue, ahead, time, capacity, types, publish] of EVENTS) {
          const date = addDays(today, ahead);
          const { slug } = await events.create(user, { name, type, venue, date, time, endTime: '23:30', capacity, description: `${name} at ${venue}, organised by PEC Events.` });
          await events.saveSetup(user, slug, 'categories', {
            categories: types.map(([label, price, quantity]) => ({ name: label, price: BigInt(price), quantity, salesStart: addDays(today, -30), salesEnd: date, maxPerOrder: 10 })),
          });
          if (publish) await events.publish(user, slug);
        }
      });

      await as('Olivier Mugenzi', async (user) => {
        const parties = get(PartiesService);
        const supplierIds: string[] = [];
        for (const [i, name] of SUPPLIERS.entries()) {
          supplierIds.push((await parties.createSupplier(user, { name, tin: String(101_000_001 + i), paymentTermsDays: [0, 14, 30][i % 3]!, leadTimeDays: 5 })).id);
        }
        for (const [name, category, supplier, price, stock, sku] of PRODUCTS) {
          const cost = BigInt(Math.round((price / 1.18) * 0.0062) * 100);
          await get(ProductsService).create(user, { name, category, supplierId: supplierIds[supplier]!, price: BigInt(price), cost, lowStockAt: price > 20_000 ? 15 : 20, openingStock: stock }, sku);
        }
        const customerIds: string[] = [];
        for (const [name, phone, area] of CUSTOMERS) customerIds.push((await parties.createCustomer(user, { name, phone, area })).id);

        const orders = get(OrdersService);
        const sellable = await orders.sellable(user);
        for (const [i, customerId] of customerIds.slice(0, 4).entries()) {
          const { ref } = await orders.createDraft(user);
          await orders.saveDraft(user, ref, { customerId, lines: [{ variantId: sellable.items[i % sellable.items.length]!.variant.id, qty: 1 }], pickup: true });
          await orders.place(user, ref, { mode: 'cod' });
        }
      });

      for (const [title, requester, category, description, qty, unitPrice, payee] of REQUISITIONS) {
        await as(requester, async (user) => {
          const requisitions = get(RequisitionsService);
          const { ref } = await requisitions.create(user);
          await requisitions.save(user, ref, { title, purpose: `${title}: needed for planned work.`, category, neededBy: addDays(today, 14), items: [{ description, qty, unitPrice: BigInt(unitPrice) }], payee: { name: payee }, payMethod: 'bank' });
          await requisitions.submit(user, ref);
        });
      }

      await as(ceo, async (user) => {
        const contracts = get(ContractsService);
        for (const [title, category, party, departmentId, owner, value, months, sign] of CONTRACTS) {
          const start = addDays(today, -60);
          const c = await contracts.create(user, { title, category, party, departmentId, ownerId: people.get(owner)!.id, start, end: addDays(addMonths(start, months), -1), value: BigInt(value), paymentTerms: '30 days from invoice', noticeDays: 30 });
          if (sign) await contracts.sign(user, c.ref);
        }
        const taxes = get(TaxesService);
        await taxes.generateCalendar(Number(today.slice(0, 4)));
        await taxes.generateCalendar(Number(today.slice(0, 4)) + 1);
      });

      const counts = await history(app, { tx, companyId, as, userId: (name) => people.get(name)!.id, accountIds, booksStart });
      logger.log(`Generated history: ${Object.entries(counts).map(([k, n]) => `${n} ${k}`).join(', ')}.`);
    }),
  );
}
