/** The register engine: list, read, create, edit and move any register, plus the daily job. */
import { Injectable, type OnApplicationBootstrap } from '@nestjs/common';
import { sql } from 'drizzle-orm';
import { z } from 'zod';
import { TxService } from '../../database/tx.service.js';
import { PaymentPurposeRegistry } from '../../payments/purpose.js';
import { AuditService } from '../../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../../shared/auth/session-user.js';
import { AppError } from '../../shared/errors.js';
import { LEDGER } from '../../finance/ledger/accounts.js';
import { LedgerService } from '../../finance/ledger/ledger.service.js';
import { Clock } from '../../shared/clock.js';
import { StorageService } from '../../shared/storage/storage.service.js';
import { assertRe, DEPT } from '../common.js';
import { rows } from '../queries.js';
import { AssociationsService } from './associations.service.js';
import { BillingService } from './billing.service.js';
import { MarketService } from './market.service.js';
import { OwnersService } from './owners.service.js';
import { add, listQuery, must, page, patch, tableName, view, type Rec } from './records.js';
import { TenancyService } from './tenancy.service.js';
import type { Register } from './types.js';
import { UpkeepService } from './upkeep.service.js';

@Injectable()
export class RentalsService implements OnApplicationBootstrap {
  private all?: Record<string, Register>;

  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly ledger: LedgerService,
    private readonly purposes: PaymentPurposeRegistry,
    private readonly market: MarketService,
    private readonly tenancy: TenancyService,
    private readonly billing: BillingService,
    private readonly upkeep: UpkeepService,
    private readonly owners: OwnersService,
    private readonly storage: StorageService,
    private readonly associations: AssociationsService,
  ) {}

  /** Photo keys sent with a record or a step are checked in storage before the transaction. */
  private async checkPhotos(body: { photos?: string[] }) {
    const uploads = await Promise.all((body.photos ?? []).map((k) => this.storage.verifyUpload(k)));
    if (uploads.some((u) => !u.mime.startsWith('image/'))) throw new AppError('invalid', 'Photos must be images.');
  }

  async files(kind: string, id: string) {
    const rec = await this.get(kind, id);
    const data = rec as { photos?: string[]; result?: { photos?: string[] }; completion?: { photos?: string[] }; documents?: { key: string; name: string }[] };
    const photos = [data.photos, data.result?.photos, data.completion?.photos].flatMap((p) => p ?? []).map((key, i) => ({ key, name: `Photo ${i + 1}` }));
    return Promise.all([...(data.documents ?? []), ...photos].map(async (f) => ({ name: f.name, url: await this.storage.presignDownload(f.key, f.name) })));
  }

  /** Deposits and payouts also pay holding deposits, instalments and deposit refunds. Wraps the handlers registered at init. */
  onApplicationBootstrap() {
    const deposit = this.purposes.get('deposit');
    const mine = (type: string) => type === 'application' || type === 'instalment' || type === 'contribution';
    this.purposes.register({
      purposes: ['deposit'],
      authorize: (user) => deposit.authorize(user),
      describe: async (tx, subject, wanted, user) => {
        if (!mine(subject.type)) return deposit.describe(tx, subject, wanted, user);
        const kind = subject.type === 'application' ? 'applications' : subject.type === 'contribution' ? 'contributions' : 'instalments';
        const rec = await must(tx, kind, subject.id!);
        if (kind === 'applications' ? !['screening', 'approved'].includes(rec.status) : rec.status !== 'due') throw new AppError('conflict', 'This is not waiting for payment.');
        return { amount: rec.amount!, direction: 'in', partyId: rec.partyId, label: `${{ applications: 'Holding deposit', contributions: 'Contribution', instalments: 'Instalment' }[kind]} ${rec.ref}` };
      },
      apply: async (tx, intent, actor, booking) => {
        if (!mine(intent.subjectType)) return deposit.apply(tx, intent, actor, booking);
        if (intent.subjectType === 'contribution') return this.associations.paid(tx, intent.subjectId!, booking, intent.amount);
        if (intent.subjectType === 'instalment') return this.owners.instalmentPaid(tx, intent.subjectId!, booking, intent.amount);
        const rec = await must(tx, 'applications', intent.subjectId!, true);
        if (rec.status !== 'approved') throw new AppError('conflict', 'This application is not waiting for a deposit.');
        await this.ledger.moveMoney(tx, { accountId: booking.accountId, amount: intent.amount, direction: 'in', ledgerCode: LEDGER.deposits, departmentId: DEPT, date: this.clock.today(), memo: `Holding deposit ${rec.ref}`, source: { type: 'application', id: rec.id, ref: rec.ref }, reference: booking.reference, method: booking.method as 'momo' });
        await patch(tx, rec, { status: 'deposit-paid', data: { holdingPaid: String(intent.amount) } });
      },
    });

    const payout = this.purposes.get('payout');
    this.purposes.register({
      purposes: ['payout'],
      authorize: (user) => payout.authorize(user),
      describe: async (tx, subject, wanted, user) => {
        if (subject.type !== 'deposit-settlement') return payout.describe(tx, subject, wanted, user);
        const rec = await must(tx, 'settlements', subject.id!);
        if (rec.status !== 'approved') throw new AppError('conflict', 'This settlement is not approved for payment.');
        return { amount: rec.amount!, direction: 'out', partyId: rec.partyId, phone: wanted.phone, label: `Deposit refund ${rec.ref}` };
      },
      apply: async (tx, intent, actor, booking) =>
        intent.subjectType === 'deposit-settlement' ? this.tenancy.refunded(tx, intent.subjectId!, booking, intent.amount) : payout.apply(tx, intent, actor, booking),
    });
  }

  private def(kind: string): Register {
    this.all ??= { ...this.market.registers(), ...this.tenancy.registers(), ...this.billing.registers(), ...this.upkeep.registers(), ...this.owners.registers(), ...this.associations.registers() };
    const def = Object.hasOwn(this.all, kind) ? this.all[kind] : undefined;
    if (!def) throw new AppError('not-found', 'Unknown register.');
    return def;
  }

  private parse(schema: z.ZodType, body: unknown): any {
    const result = schema.safeParse(body ?? {});
    if (!result.success) {
      const issues = result.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message }));
      throw new AppError('invalid', issues.map((i) => `${i.field}: ${i.message}`).join('; '), issues);
    }
    return result.data;
  }

  list(kind: string, q: z.output<typeof listQuery>) {
    this.def(kind);
    return this.tx.withTx((tx) => page(tx, kind, q));
  }

  get(kind: string, id: string) {
    this.def(kind);
    return this.tx.withTx(async (tx) => view(await must(tx, kind, id)));
  }

  private log(kind: string, rec: Rec, what: string, action: 'create' | 'update') {
    return this.audit.record({ action, entity: kind, entityId: rec.id, entityRef: rec.ref, summary: `${what} ${rec.ref}` });
  }

  async create(user: SessionUser, kind: string, input: unknown) {
    assertRe(user, 'create');
    const def = this.def(kind);
    // Registers without a form are written by the system only.
    if (def.schema instanceof z.ZodNever) throw new AppError('forbidden', 'This record is created by the system.');
    const body = this.parse(def.schema, input);
    await this.checkPhotos(body);
    return this.tx.withTx(async (tx) => {
      const columns = await def.create?.({ tx, user, body });
      const rec = await add(tx, kind, def.prefix, { status: def.status, ...columns, data: body });
      await this.tenancy.afterCreate(tx, kind, rec);
      await this.owners.afterCreate(tx, kind, rec);
      await this.log(kind, rec, 'Added', 'create');
      return view(rec);
    });
  }

  async command(user: SessionUser, kind: string, id: string, verb: string, input: unknown) {
    const def = this.def(kind);
    const action = def.actions && Object.hasOwn(def.actions, verb) ? def.actions[verb] : undefined;
    if (!action) throw new AppError('not-found', 'Unknown action.');
    if (action.finance) assertCan(user, 'transactions', 'edit');
    else assertRe(user, 'edit');
    let body = action.schema ? this.parse(action.schema, input) : {};
    await this.checkPhotos(body);
    if (action.pre) body = { ...body, ...((await action.pre(body)) as object) };
    return this.tx.withTx(async (tx) => {
      const rec = await must(tx, kind, id, true);
      if (action.from && !action.from.includes(rec.status)) throw new AppError('conflict', `Not possible while it is ${rec.status}.`);
      const values = (await action.run?.({ tx, user, rec, body })) ?? {};
      // Actions may have patched the row themselves.
      const fresh = await must(tx, kind, rec.id);
      const next = await patch(tx, fresh, { ...(action.to && { status: action.to }), ...values });
      await this.log(kind, next, `${verb}:`, 'update');
      return view(next);
    });
  }

  /** What the forms pick from. shortcut: every row, these are small tables; add search past a few thousand. */
  options() {
    return this.tx.withTx(async (tx) => {
      const opt = async (q: ReturnType<typeof sql>) => rows<{ value: string; label: string }>(tx, q);
      const records = (kind: string, label: ReturnType<typeof sql>) => {
        const where = tableName(kind) === 'real_estate.rental_records' ? sql`where kind = ${kind}` : sql``;
        return opt(sql`select id as value, ${label} as label from ${sql.raw(tableName(kind))} ${where} order by id desc`);
      };
      return {
        units: await opt(sql`select u.id as value, p.name || ' ' || u.label as label from real_estate.units u join real_estate.properties p on p.id = u.property_id where u.deleted_at is null order by 2`),
        properties: await opt(sql`select id as value, name as label from real_estate.properties order by name`),
        landlords: await opt(sql`select id as value, name as label from real_estate.landlords order by name`),
        leases: await opt(sql`select l.id as value, l.ref || ' · ' || t.name as label from real_estate.leases l join real_estate.tenants t on t.id = l.tenant_id where l.status <> 'ended' order by l.ref desc`),
        deals: await opt(sql`select ref as value, title as label from real_estate.deals where stage not in ('completed', 'withdrawn') order by ref desc`),
        tickets: await opt(sql`select ref as value, ref || ' · ' || title as label from real_estate.maintenance_tickets where status not in ('done', 'cancelled') order by ref desc`),
        agents: await opt(sql`select id as value, name as label from identity.users where department_id = 'real-estate' and status = 'active' order by name`),
        contractors: await records('contractors', sql`data->>'name'`),
        meters: await records('meters', sql`(data->>'type') || ' ' || (data->>'number')`),
        listings: await records('listings', sql`data->>'title'`),
        projects: await records('projects', sql`data->>'name'`),
        projectUnits: await records('project-units', sql`ref || ' · ' || (data->>'label') || ' (' || status || ')'`),
        reservations: await records('reservations', sql`ref || ' · ' || (data->>'name')`),
        associations: await records('associations', sql`data->>'name'`),
        moneyAccounts: await opt(sql`select id as value, name as label from finance.accounts where deleted_at is null order by name`),
      };
    });
  }

  /** Monthly billing, escalations, collections and preventive work. Each step is safe to repeat. */
  async daily() {
    await this.billing.escalations();
    await this.billing.monthly();
    await this.billing.collections();
    await this.upkeep.run();
    await this.associations.run();
    await this.market.reminders();
  }
}
