/**
 * Creates the records of a checked import through the module services, and takes them back.
 * Opening balances go to the ledger; bank lines are stored directly (one file may span months,
 * which `importStatement` refuses).
 */
import { Injectable } from '@nestjs/common';
import { and, eq, inArray, ne, sql } from 'drizzle-orm';
import type { Tx } from '../database/database.module.js';
import {
  accounts,
  bankStatementLines,
  customers,
  leases,
  rentInvoices,
  orderLines,
  products,
  properties,
  purchaseOrderLines,
  stockAdjustments,
  stockMovements,
  suppliers,
  tenants,
  units,
  variants,
} from '../database/schema/index.js';
import { addDays, addMonths } from '../domain/dates.js';
import { PRODUCT_CATEGORIES, PROPERTY_TYPES, UNIT_TYPES, type CheckedRow, type ImportContext } from '../domain/import-rules.js';
import type { ImportType } from '../domain/import.js';
import { stockLevels } from '../database/schema/stock.js';
import { StockRepository } from '../ecommerce/stock.repository.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { PartiesService } from '../ecommerce/parties.service.js';
import { ProductsService } from '../ecommerce/products.service.js';
import { LeasesService } from '../real-estate/leases.service.js';
import { PropertiesService } from '../real-estate/properties.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { SearchService } from '../shared/search/search.service.js';

export type Created = { type: string; id: string };
export type Previous = Record<string, { openingBalance: string; openingDate: string; entryId?: string }>;
export type ImportRun = { companyId: string; userId: string; jobId: string; fileName: string; today: string; context: ImportContext };

const OPENING_EQUITY = '3000';

const str = (v: unknown) => (v === undefined ? undefined : String(v));
const rwf = (v: unknown) => BigInt(Math.round(Number(v ?? 0)));
/** The checker already matched the choice; anything else here is a bug worth failing on. */
const choice = <T extends string>(v: unknown, options: readonly T[], fallback?: T): T => {
  const hit = options.find((o) => o === v) ?? fallback;
  if (!hit) throw new AppError('invalid', `Unknown value "${String(v)}".`);
  return hit;
};

/** True when Postgres refused because another record still points at this one. */
function isReferenced(error: unknown): boolean {
  for (let e = error as { code?: string; cause?: unknown } | undefined; e; e = e.cause as typeof e) if (e.code === '23503') return true;
  return false;
}

@Injectable()
export class Importers {
  constructor(
    private readonly ledger: LedgerService,
    private readonly searching: SearchService,
    private readonly leases: LeasesService,
    private readonly properties: PropertiesService,
    private readonly products: ProductsService,
    private readonly parties: PartiesService,
    private readonly stock: StockRepository,
  ) {}

  /** `rows` are the importable ones only. Created links are in creation order (parents first). */
  async create(tx: Tx, type: ImportType, rows: CheckedRow['clean'][], run: ImportRun): Promise<{ created: Created[]; previous?: Previous }> {
    const created: Created[] = [];
    const own = { companyId: run.companyId, createdBy: run.userId };
    // The import already passed `canImport`; the module services' own matrix check must not refuse it again.
    const user: SessionUser = { userId: run.userId, companyId: run.companyId, role: 'ceo', departmentId: null, permissions: {}, approvalLimit: null, accessEndsAt: null, mfa: true };

    // The services join this transaction, so one bad row rolls the whole import back.
    switch (type) {
      case 'tenants':
        for (const c of rows) {
          const t = await this.leases.createTenant(user, { name: str(c.name)!, kind: 'person', email: str(c.email), phone: str(c.phone), idNumber: str(c.nationalId) });
          created.push({ type: 'tenant', id: t.id });
          if (!c.unitId) continue;
          const start = str(c.leaseStart)!;
          const { lease } = await this.leases.importLease(user, {
            unitId: str(c.unitId)!,
            tenantId: t.id,
            start,
            end: str(c.leaseEnd) ?? addDays(addMonths(start, 12), -1),
            months: 12,
            rent: rwf(c.rent),
            frequency: 'monthly',
            deposit: rwf(c.deposit),
            dueDay: 5,
          });
          created.push({ type: 'lease', id: lease.id });
        }
        break;

      case 'properties': {
        const byName = new Map<string, string>();
        for (const c of rows) {
          const name = str(c.property)!;
          const kind = choice(c.propertyType, PROPERTY_TYPES);
          const fallback = kind === 'houses' ? 'house' : kind === 'offices' ? 'office' : kind === 'commercial' ? 'shop' : '1-bed';
          const unit = { label: str(c.unit)!, type: choice(c.unitType, UNIT_TYPES, fallback), floor: 0, sizeSqm: Math.round(Number(c.size) || 40), rent: rwf(c.rent) };
          const propertyId = str(c.propertyId) ?? byName.get(name.toLowerCase());
          if (propertyId) {
            for (const u of await this.properties.addUnits(user, propertyId, [unit])) created.push({ type: 'unit', id: u.id });
            continue;
          }
          // Import files carry no UPI or street.
          const input = { name, type: kind, landlordId: str(c.landlordId)!, district: str(c.district)!, sector: (str(c.sector) ?? str(c.district))!, units: [unit] };
          const p = await this.properties.create(user, input as unknown as Parameters<PropertiesService['create']>[1]);
          byName.set(name.toLowerCase(), p.id);
          created.push({ type: 'property', id: p.id }, ...p.units.map((u) => ({ type: 'unit', id: u.id })));
        }
        break;
      }

      case 'products':
        for (const c of rows) {
          const reorder = Number(c.reorder ?? 0);
          const p = await this.products.create(
            user,
            { name: str(c.name)!, category: choice(c.category, PRODUCT_CATEGORIES), supplierId: str(c.supplierId)!, cost: rwf(c.cost), price: rwf(c.price), lowStockAt: reorder, maxStock: Math.max(1, (reorder || 1) * 4), openingStock: Number(c.stock) || 0 },
            str(c.sku)!,
          );
          created.push({ type: 'product', id: p.id });
        }
        break;

      case 'customers':
        for (const c of rows) {
          const row = await this.parties.createCustomer(user, { name: str(c.name)!, email: str(c.email), phone: str(c.phone), tin: str(c.tin), area: str(c.address) });
          created.push({ type: 'customer', id: row.id });
        }
        break;

      case 'suppliers':
        for (const c of rows) {
          const row = await this.parties.createSupplier(user, { name: str(c.name)!, tin: str(c.tin)!, phone: str(c.phone), email: str(c.email), paymentTermsDays: Number(c.terms ?? 30) });
          created.push({ type: 'supplier', id: row.id });
        }
        break;

      case 'opening-balances': {
        const asOf = run.context.booksStart;
        if (!asOf) throw new AppError('invalid', 'Set the books start date in Company profile first.');
        await this.ledger.assertOpen(tx, asOf);
        const previous: Previous = {};
        for (const c of rows) {
          const id = str(c.accountId)!;
          // Locks and materialises the balance row BEFORE the opening figure changes, so it isn't counted twice.
          const { account } = (await this.ledger.lockAccounts(tx, [id])).get(id)!;
          const delta = rwf(c.balance) - account.openingBalance;
          await tx.update(accounts).set({ openingBalance: rwf(c.balance), openingDate: asOf, version: sql`${accounts.version} + 1` }).where(eq(accounts.id, id));
          previous[id] = { openingBalance: account.openingBalance.toString(), openingDate: account.openingDate };
          if (delta !== 0n) {
            const { entryId } = await this.ledger.moveMoney(tx, {
              accountId: id,
              amount: delta < 0n ? -delta : delta,
              direction: delta < 0n ? 'out' : 'in',
              ledgerCode: OPENING_EQUITY,
              date: asOf,
              memo: `Opening balance: ${account.name}`,
              source: { type: 'import', id: run.jobId, ref: run.fileName },
              allowOverdraft: true,
            });
            previous[id].entryId = entryId;
          }
          created.push({ type: 'account', id });
        }
        return { created, previous };
      }

      case 'transactions':
        // Unmatched statement lines for reconciliation; never posted to the ledger here.
        for (const c of rows) {
          const [line] = await tx
            .insert(bankStatementLines)
            .values({ ...own, accountId: str(c.accountId)!, date: str(c.date)!, amount: rwf(c.amount), description: str(c.description)! })
            .returning({ id: bankStatementLines.id });
          created.push({ type: 'statement-line', id: line.id });
        }
        break;
    }
    return { created };
  }

  /** Removes what is untouched; returns what was kept because it changed or something depends on it. */
  async undo(tx: Tx, created: Created[], previous: Previous): Promise<Created[]> {
    const kept: Created[] = [];
    // Newest first, so children go before their parents.
    for (const link of [...created].reverse()) {
      if (link.type === 'account') {
        const before = previous[link.id];
        if (!before) continue;
        if (before.entryId) await this.ledger.reverse(tx, before.entryId, 'Import undone');
        await tx
          .update(accounts)
          .set({ openingBalance: BigInt(before.openingBalance), openingDate: before.openingDate, version: sql`${accounts.version} + 1` })
          .where(eq(accounts.id, link.id));
        continue;
      }
      try {
        // Savepoint: a foreign key refusal only rolls back this one record.
        const removed = await tx.transaction((sp) => this.remove(sp, link));
        if (!removed) kept.push(link);
        else await this.searching.remove(tx, link.type, link.id);
      } catch (error) {
        if (!isReferenced(error)) throw error;
        kept.push(link);
      }
    }
    return kept;
  }

  /** False = leave it (edited since the import, or in use). */
  private async remove(tx: Tx, { type, id }: Created): Promise<boolean> {
    const table = { 'statement-line': bankStatementLines, lease: leases, tenant: tenants, unit: units, property: properties, product: products, customer: customers, supplier: suppliers }[type];
    if (!table) return false;
    const [row] = await tx.select().from(table).where(eq(table.id, id)).for('update');
    if (!row) return true;
    if (row.version > 1) return false;
    if ('matchedTransactionId' in row && row.matchedTransactionId) return false;
    if (type === 'product') return this.removeProduct(tx, id);
    // A lease's own charges go with it; a recorded payment still refuses (foreign key), keeping both.
    if (type === 'lease') await tx.delete(rentInvoices).where(eq(rentInvoices.leaseId, id));
    await tx.delete(table).where(eq(table.id, id));
    return true;
  }

  private async removeProduct(tx: Tx, id: string): Promise<boolean> {
    const mine = await tx.select({ id: variants.id, sku: variants.sku }).from(variants).where(eq(variants.productId, id));
    const ids = mine.map((v) => v.id);
    if (ids.length) {
      const used = await Promise.all([
        tx.select({ id: stockMovements.id }).from(stockMovements).where(and(inArray(stockMovements.variantId, ids), ne(stockMovements.reason, 'opening'))).limit(1),
        tx.select({ id: orderLines.id }).from(orderLines).where(inArray(orderLines.variantId, ids)).limit(1),
        tx.select({ id: purchaseOrderLines.id }).from(purchaseOrderLines).where(inArray(purchaseOrderLines.variantId, ids)).limit(1),
        tx.select({ id: stockAdjustments.id }).from(stockAdjustments).where(inArray(stockAdjustments.variantId, ids)).limit(1),
      ]);
      if (used.some((u) => u.length)) return false;
    }
    const opening = ids.length ? await tx.select().from(stockMovements).where(inArray(stockMovements.variantId, ids)) : [];
    if (!opening.length) {
      if (ids.length) await tx.delete(stockLevels).where(inArray(stockLevels.variantId, ids));
      if (ids.length) await tx.delete(variants).where(inArray(variants.id, ids));
      await tx.delete(products).where(eq(products.id, id));
      return true;
    }
    // Stock movements are append-only: cancel the opening stock and archive, freeing SKU and slug.
    await this.stock.move(
      tx,
      opening.map((m) => ({ variantId: m.variantId, qty: -m.qty, reason: 'opening' as const, locationId: m.locationId ?? undefined, source: { type: 'import' as const, id: m.sourceId ?? m.variantId }, note: 'Import undone' })),
    );
    const suffix = `~undone-${uuidv7().slice(-8)}`;
    for (const v of mine) await tx.update(variants).set({ sku: v.sku + suffix }).where(eq(variants.id, v.id));
    await tx
      .update(products)
      .set({ status: 'archived', sku: sql`${products.sku} || ${suffix}`, slug: sql`${products.slug} || ${suffix}`, version: sql`${products.version} + 1` })
      .where(eq(products.id, id));
    return true;
  }
}
