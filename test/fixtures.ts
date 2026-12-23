/**
 * The smallest company the flows need, built through the real services so ledger, numbering,
 * search and audit agree. Test data only: nothing in src/ creates it.
 */
import { PasswordHasher } from '@nestjs/authentication';
import type { INestApplicationContext, Type } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { getDrizzleToken } from '@nestjs/drizzle';
import { and, eq } from 'drizzle-orm';
import type { Env } from '../src/config/env.js';
import type { Database } from '../src/database/database.module.js';
import { companies, companyProfile, departments, platformUsers, users } from '../src/database/schema/index.js';
import { TxService } from '../src/database/tx.service.js';
import type { OperatingDepartment } from '../src/domain/common.js';
import { addDays, addMonths } from '../src/domain/dates.js';
import type { RoleSlug } from '../src/domain/people.js';
import { PartiesService } from '../src/ecommerce/parties.service.js';
import { ProductsService } from '../src/ecommerce/products.service.js';
import { EventsService } from '../src/events/events.service.js';
import { AccountsService } from '../src/finance/accounts/accounts.service.js';
import { CompanyBootstrapService } from '../src/org/company-bootstrap.service.js';
import { LeasesService } from '../src/real-estate/leases.service.js';
import { PropertiesService } from '../src/real-estate/properties.service.js';
import { blindIndex, encrypt } from '../src/shared/auth/secrets.js';
import type { SessionUser } from '../src/shared/auth/session-user.js';
import { Clock } from '../src/shared/clock.js';
import { uuidv7 } from '../src/shared/ids.js';
import { CompanyContext } from '../src/shared/tenancy.js';

type Person = [key: string, email: string, role: RoleSlug, department?: OperatingDepartment];
const PEOPLE: Person[] = [
  ['ceo', 'ceo', 'ceo'],
  ['finance', 'finance', 'finance-manager'],
  ['accountant', 'accountant', 'accountant'],
  ['manager', 'property.manager', 'department-manager', 'real-estate'],
  ['events', 'events.manager', 'department-manager', 'events'],
  ['store', 'store.manager', 'department-manager', 'ecommerce'],
  ['staff', 'staff', 'department-staff', 'real-estate'],
  ['door', 'door', 'door-staff', 'events'],
  ['auditor', 'auditor', 'auditor'],
];

export const emailOf = (key: string) => `${PEOPLE.find(([k]) => k === key)![1]}@pec.rw`;

export async function createFixture(app: INestApplicationContext, owner: { email: string; password: string }, password: string) {
  const get = <T>(type: Type<T>) => app.get<T>(type, { strict: false });
  const db = app.get<Database>(getDrizzleToken(), { strict: false });
  const hasher = get(PasswordHasher as unknown as Type<PasswordHasher>);
  const piiKey = app.get<ConfigService<Env, true>>(ConfigService, { strict: false }).get('PII_KEY', { infer: true });
  const today = get(Clock).today();
  const booksStart = addMonths(`${today.slice(0, 7)}-01`, -6);

  await db.insert(platformUsers).values({ email: owner.email, name: 'Platform owner', role: 'platform-owner', passwordHash: await hasher.hash(owner.password) });

  const companyId = uuidv7();
  const passwordHash = await hasher.hash(password);
  const ids = Object.fromEntries(PEOPLE.map(([key]) => [key, uuidv7()])) as Record<string, string>;
  const ceo = ids.ceo!;
  await db.transaction(async (tx) => {
    await tx.insert(companies).values({ id: companyId, name: 'PEC Ltd', slug: 'pec', createdBy: ceo });
    await tx.insert(companyProfile).values({ companyId, name: 'PEC Ltd', tin: '108220331', address: 'KG 7 Ave, Kigali', booksStart, createdBy: ceo });
    await tx.insert(users).values(
      PEOPLE.map(([key, , role, departmentId], i) => {
        const phone = `+25078800010${i}`;
        const manager = role === 'ceo' ? undefined : departmentId === 'real-estate' && key === 'staff' ? 'manager' : key === 'door' ? 'events' : key === 'accountant' ? 'finance' : 'ceo';
        return {
          id: ids[key]!,
          companyId,
          createdBy: ceo,
          slug: key,
          name: `Test ${key}`,
          email: emailOf(key),
          phoneEnc: encrypt(piiKey, phone),
          phoneBidx: blindIndex(piiKey, phone),
          role,
          departmentId,
          title: role,
          status: 'active' as const,
          managerId: manager && ids[manager],
          accessEndsAt: role === 'auditor' ? addDays(today, 30) : undefined,
          passwordHash,
        };
      }),
    );
    await get(CompanyBootstrapService).provision(tx, companyId, ceo);
    for (const [key, head] of [['real-estate', 'manager'], ['events', 'events'], ['ecommerce', 'store'], ['finance', 'finance']] as const) {
      await tx.update(departments).set({ headId: ids[head] }).where(and(eq(departments.companyId, companyId), eq(departments.key, key)));
    }
  });

  await CompanyContext.run({ companyId }, () =>
    get(TxService).withTx(async () => {
      /** Runs `fn` as that person, so audit, numbering and ownership carry their id. */
      const as = <T>(key: string, fn: (user: SessionUser) => Promise<T>) => {
        const [, , role, departmentId = null] = PEOPLE.find(([k]) => k === key)!;
        const user: SessionUser = { userId: ids[key]!, companyId, role, departmentId, permissions: {}, approvalLimit: null, accessEndsAt: null, mfa: true };
        return CompanyContext.run({ companyId, userId: user.userId }, () => fn(user));
      };

      await as('finance', async () => {
        const accounts = get(AccountsService);
        const base = { openingDate: booksStart, openingBalance: 10_000_000n };
        await accounts.create({ ...base, name: 'BK Main', kind: 'bank', institution: 'Bank of Kigali', numberMasked: '••4471' });
        await accounts.create({ ...base, name: 'MTN MoMo', kind: 'momo', institution: 'MTN Rwanda', numberMasked: '••3307' });
      });

      // One lease, never paid, so rent is owed on any run day.
      await as('manager', async (user) => {
        const properties = get(PropertiesService);
        const leases = get(LeasesService);
        const landlord = await properties.createLandlord(user, { name: 'Test Landlord', kind: 'person', commissionBps: 1000, paymentDay: 10, bankName: 'Bank of Kigali' } as Parameters<PropertiesService['createLandlord']>[1]);
        const property = await properties.create(user, {
          name: 'Kacyiru Heights',
          type: 'apartments',
          landlordId: landlord.id,
          district: 'Gasabo',
          sector: 'Kacyiru',
          street: 'KG 7 Ave',
          upi: '1/02/01/01/1200',
          amenities: [],
          units: [{ label: 'A-01', type: '2-bed', floor: 0, sizeSqm: 60, rent: 350_000n }],
        });
        const tenant = await leases.createTenant(user, { name: 'Test Tenant', kind: 'person', phone: '+250788001000' });
        await leases.importLease(user, { unitId: property.units[0]!.id, tenantId: tenant.id, start: booksStart, months: 24, rent: 350_000n, frequency: 'monthly', deposit: 700_000n, dueDay: 5 });
      });

      await as('events', async (user) => {
        const events = get(EventsService);
        const date = addDays(today, 5);
        const { slug } = await events.create(user, { name: 'Kigali Jazz Night', type: 'concert', venue: 'Kigali Convention Centre', date, time: '19:00', endTime: '23:30', capacity: 100, description: 'Test event.' });
        await events.saveSetup(user, slug, 'categories', { categories: [{ name: 'Regular', price: 25_000n, quantity: 100, salesStart: addDays(today, -30), salesEnd: date, maxPerOrder: 10 }] });
        await events.publish(user, slug);
      });

      await as('store', async (user) => {
        const parties = get(PartiesService);
        const supplier = await parties.createSupplier(user, { name: 'Test Supplier', tin: '101000001', paymentTermsDays: 14, leadTimeDays: 5 });
        await get(ProductsService).create(user, { name: 'Water bottle 1L', category: 'home-kitchen', supplierId: supplier.id, price: 15_000n, cost: 7_900n, lowStockAt: 20, openingStock: 45 }, 'HK-WB-1L');
        // Enough audited actions for the chain check (> 50 after the flows).
        for (let i = 0; i < 12; i++) await parties.createCustomer(user, { name: `Test Customer ${i + 1}`, phone: `07883001${String(i).padStart(2, '0')}`, area: 'Kimihurura' });
      });
    }),
  );
}
