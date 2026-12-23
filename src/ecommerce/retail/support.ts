import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq, inArray, sql } from 'drizzle-orm';
import type { Env } from '../../config/env.js';
import type { Tx } from '../../database/database.module.js';
import { customers, orders, products, suppliers, variants } from '../../database/schema/ecommerce.js';
import { loyaltyEntries } from '../../database/schema/shop.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { Clock } from '../../shared/clock.js';
import { CommsService } from '../../comms/comms.service.js';
import { decrypt } from '../../shared/auth/secrets.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { AppError } from '../../shared/errors.js';
import { CompanyContext } from '../../shared/tenancy.js';
import { uuidv7 } from '../../shared/ids.js';
import { DEPT, found, tenant } from '../access.js';
import { pointsBalance } from '../stored-value.js';
import { pointsFor } from './rules.js';

export const newRef = (prefix: string, length = 8) => `${prefix}-${uuidv7().replaceAll('-', '').slice(-length).toUpperCase()}`;

/** For work a customer, supplier or webhook starts: the staff permission check does not apply to them. */
export const systemUser = (id: string) =>
  ({ userId: id, companyId: CompanyContext.require().companyId, role: 'ceo', departmentId: null, permissions: {}, approvalLimit: null, accessEndsAt: null, mfa: true }) as unknown as SessionUser;

/** Lookups every retail service needs. */
@Injectable()
export class RetailSupport {
  constructor(
    private readonly auditLog: AuditService,
    private readonly clock: Clock,
    private readonly ledger: LedgerService,
    private readonly comms: CommsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  audit(entity: string, row: { id: string }, ref: string, summary: string, action: 'create' | 'update' = 'update') {
    return this.auditLog.record({ action, entity, entityId: row.id, entityRef: ref, summary, module: 'ecommerce' });
  }

  phoneOf(c: { phoneEnc: string | null } | undefined) {
    return c?.phoneEnc ? decrypt(this.config.get('PII_KEY', { infer: true }), c.phoneEnc) : undefined;
  }

  async order(tx: Tx, ref: string) {
    return found((await tx.select().from(orders).where(eq(orders.ref, ref)))[0], `Order ${ref}`);
  }

  async customer(tx: Tx, slug: string) {
    return found((await tx.select().from(customers).where(eq(customers.slug, slug)))[0], `Customer ${slug}`);
  }

  async supplier(tx: Tx, slugOrName: string) {
    return found(
      (await tx.select().from(suppliers).where(sql`${suppliers.slug} = ${slugOrName} or lower(${suppliers.name}) = lower(${slugOrName})`).limit(1))[0],
      `Supplier ${slugOrName}`,
    );
  }

  /** SKU (product or variant) or barcode → the variant. */
  async variantsBySku(tx: Tx, skus: string[]) {
    const rows = await tx
      .select({ variant: variants, product: products })
      .from(variants)
      .innerJoin(products, eq(products.id, variants.productId))
      .where(sql`${variants.sku} in ${skus} or ${products.sku} in ${skus} or ${variants.barcode} in ${skus} or ${products.barcode} in ${skus}`);
    return new Map(
      skus.map((sku) => {
        const hit = rows.find((r) => r.variant.sku === sku || r.variant.barcode === sku) ?? rows.find((r) => r.product.sku === sku || r.product.barcode === sku);
        return [sku, found(hit, `SKU ${sku}`)];
      }),
    );
  }

  async names(tx: Tx, variantIds: string[]) {
    const rows = variantIds.length
      ? await tx.select({ id: variants.id, sku: variants.sku, name: products.name }).from(variants).innerJoin(products, eq(products.id, variants.productId)).where(inArray(variants.id, variantIds))
      : [];
    return new Map(rows.map((r) => [r.id, r]));
  }

  /** Order SMS. A missing phone is not an error: walk-ins have none. */
  tell(customer: { phoneEnc: string | null; name: string; partyId: string | null } | undefined, eventKey: string, data: Record<string, string>, text?: string) {
    const phone = this.phoneOf(customer);
    return phone ? this.comms.send(eventKey, { phone, name: customer!.name, partyId: customer!.partyId ?? undefined }, data, undefined, { channels: ['sms'], text }) : Promise.resolve([]);
  }

  points(tx: Tx, partyId: string) {
    return pointsBalance(tx, partyId);
  }

  /** Points are money we owe: expense now, liability until redeemed. Once per order. */
  async earn(tx: Tx, partyId: string | null | undefined, orderRef: string, total: bigint) {
    // Points are not earned on points spent.
    const [spent] = await tx.select({ n: sql<number>`coalesce(sum(${loyaltyEntries.points}), 0)`.mapWith(Number) }).from(loyaltyEntries).where(sql`${loyaltyEntries.orderRef} = ${orderRef} and ${loyaltyEntries.reason} = 'redeemed'`);
    const points = pointsFor(total + BigInt(spent!.n));
    if (!partyId || points <= 0) return;
    const [row] = await tx
      .insert(loyaltyEntries)
      .values({ ...tenant(), partyId, points, reason: 'earned', orderRef })
      .onConflictDoNothing()
      .returning();
    if (row) await this.journal(tx, `Loyalty points on ${orderRef}`, { type: 'order', id: row.id, ref: orderRef }, LEDGER.marketing, LEDGER.storedValue, BigInt(points));
  }

  journal(tx: Tx, memo: string, source: { type: string; id: string; ref?: string }, dr: string, cr: string, amount: bigint) {
    if (amount <= 0n) throw new AppError('invalid', 'Amount must be more than 0.');
    const side = { departmentId: DEPT };
    return this.ledger.post(tx, { date: this.clock.today(), memo, source, lines: [{ ...side, account: dr, debit: amount }, { ...side, account: cr, credit: amount }] });
  }
}
