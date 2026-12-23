import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, inArray, isNotNull, isNull, lt, ne, sql } from 'drizzle-orm';
import { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { accounts } from '../database/schema/finance.js';
import { requisitions } from '../database/schema/operations.js';
import { paymentAttempts, paymentIntents, providerEvents, refunds, type IntentMetadata } from '../database/schema/payments.js';
import { landlords, payouts } from '../database/schema/real-estate.js';
import { TxService } from '../database/tx.service.js';
import type { PaymentMethod } from '../domain/common.js';
import { accountFor } from '../finance/finance.shared.js';
import { LEDGER } from '../finance/ledger/accounts.js';
import { LedgerService } from '../finance/ledger/ledger.service.js';
import { ProviderRegistry } from '../providers/provider-registry.js';
import type { OperationKind, ProviderName, ProviderResult } from '../providers/provider.types.js';
import { SIM_HEADER, type SimulatorProvider } from '../providers/simulator.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { decodeCursor, toPage } from '../shared/pagination.js';
import { CompanyContext } from '../shared/tenancy.js';
import { PaymentMethodsService } from './methods.service.js';
import './payment.events.js';
import { assertMove, EXPIRY_MS, MAX_POLLS, pollDelayMs, providerOf, type IntentStatus } from './payments.rules.js';
import type * as s from './payments.schemas.js';
import { PaymentPurposeRegistry, type Intent, type Subject } from './purpose.js';

type NewIntent = {
  purpose: Intent['purpose'];
  subject: Subject;
  method: Intent['method'];
  amount?: bigint;
  phone?: string;
  /** `phone` came from the payee's saved method, not from whoever is paying. */
  savedPhone?: boolean;
  email?: string;
  accountId?: string;
  metadata?: IntentMetadata;
};
type Attempt = typeof paymentAttempts.$inferSelect;
const z_uuid = z.uuid();

/** Money already moved and was authorised when the intent was created: business services run as the company. */
const actorFor = (intent: Intent): SessionUser =>
  ({ userId: intent.createdBy ?? intent.id, companyId: intent.companyId, role: 'ceo', departmentId: null, permissions: {}, approvalLimit: 0, accessEndsAt: null, mfa: true }) as unknown as SessionUser;

const channelOf = (i: Intent): PaymentMethod => (i.method === 'manual' ? (i.metadata.channel ?? 'cash') : i.method);
const kindOf = (i: Intent): OperationKind => (i.purpose === 'refund' ? 'refund' : i.direction === 'in' ? 'collect' : 'payout');

@Injectable()
export class PaymentsService implements OnModuleInit {
  private readonly log = new Logger('Payments');

  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
    private readonly ledger: LedgerService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly events: DomainEventHandlers,
    private readonly providers: ProviderRegistry,
    private readonly purposes: PaymentPurposeRegistry,
    private readonly config: ConfigService<Env, true>,
    private readonly methods: PaymentMethodsService,
  ) {}

  onModuleInit() {
    this.events.on('payment.send', 'payment-send', (p) => this.send(p.intentId, p.attemptId));
    this.events.on('payment.poll', 'payment-poll', (p) => this.poll(p.attemptId, p.n));
    this.events.on('payment.webhook', 'payment-webhook', async (p) => {
      await this.check(p.attemptId);
      await this.tx.withTx((tx) => tx.update(providerEvents).set({ processedAt: this.clock.now() }).where(eq(providerEvents.id, p.eventId)));
    });
    this.events.on('payment.sim-webhook', 'payment-sim-webhook', (p) => this.simulateWebhook(p.provider, p.reference));
  }

  /* ── reads ─────────────────────────────────────────────── */

  list(q: z.output<typeof s.listQuery>) {
    const after = q.cursor ? decodeCursor(q.cursor, z_uuid) : undefined;
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select()
        .from(paymentIntents)
        .where(
          and(
            q.status ? eq(paymentIntents.status, q.status) : undefined,
            q.purpose ? eq(paymentIntents.purpose, q.purpose) : undefined,
            q.method ? eq(paymentIntents.method, q.method) : undefined,
            q.direction ? eq(paymentIntents.direction, q.direction) : undefined,
            q.partyId ? eq(paymentIntents.partyId, q.partyId) : undefined,
            q.subjectId ? eq(paymentIntents.subjectId, q.subjectId) : undefined,
            q.unapplied ? and(eq(paymentIntents.status, 'succeeded'), isNull(paymentIntents.appliedAt)) : undefined,
            after ? lt(paymentIntents.id, after) : undefined,
          ),
        )
        // uuidv7 ids are time-ordered: keyset on the primary key.
        .orderBy(desc(paymentIntents.id))
        .limit(q.limit + 1);
      return toPage(rows, q.limit, (r) => r.id);
    });
  }

  get(intentId: string) {
    return this.tx.withTx(async (tx) => ({
      ...(await this.find(tx, intentId)),
      attempts: await tx.select().from(paymentAttempts).where(eq(paymentAttempts.intentId, intentId)).orderBy(paymentAttempts.id),
      refunds: await tx.select().from(refunds).where(eq(refunds.intentId, intentId)).orderBy(refunds.id),
    }));
  }

  async byAttempt(attemptId: string) {
    return this.tx.withTx(async (tx) => {
      const [a] = await tx.select({ intentId: paymentAttempts.intentId }).from(paymentAttempts).where(eq(paymentAttempts.id, attemptId));
      if (!a) throw new AppError('not-found', 'Payment not found.');
      return this.find(tx, a.intentId);
    });
  }

  private async find(tx: Tx, intentId: string, lock = false) {
    const q = tx.select().from(paymentIntents).where(eq(paymentIntents.id, intentId));
    const [row] = lock ? await q.for('update') : await q;
    if (!row) throw new AppError('not-found', 'Payment not found.');
    return row;
  }

  /* ── create and start ──────────────────────────────────── */

  /** `user` must be allowed to ask for this payment; the amount and party come from the record itself. */
  createIntent(user: SessionUser, input: NewIntent) {
    const handler = this.purposes.get(input.purpose);
    handler.authorize(user);
    return this.tx.withTx(async (tx) => {
      const d = await handler.describe(tx, input.subject, { amount: input.amount, method: input.method, phone: input.phone, savedPhone: input.savedPhone }, user);
      if (d.amount <= 0n) throw new AppError('invalid', 'Amount must be greater than 0.');
      if (d.direction === 'out' && input.subject.id && input.purpose !== 'refund') {
        const [done] = await tx
          .select({ id: paymentIntents.id })
          .from(paymentIntents)
          .where(and(eq(paymentIntents.subjectId, input.subject.id), eq(paymentIntents.purpose, input.purpose), inArray(paymentIntents.status, ['created', 'pending', 'succeeded'])));
        if (done) throw new AppError('conflict', 'A payment for this already exists.');
      }
      const { companyId, userId } = CompanyContext.require();
      const [row] = await tx
        .insert(paymentIntents)
        .values({
          companyId,
          createdBy: userId,
          purpose: input.purpose,
          subjectType: input.subject.type,
          subjectId: input.subject.id,
          amount: d.amount,
          partyId: d.partyId ?? null,
          method: input.method,
          direction: d.direction,
          accountId: input.accountId,
          metadata: { ...input.metadata, phone: d.phone ?? input.phone, email: input.email, name: d.name, label: d.label },
        })
        .returning();
      await this.record('create', row!, `Payment of ${d.amount} RWF for ${d.label}`);
      return row!;
    });
  }

  /** Queues the provider call; nothing outside happens inside this transaction. */
  start(intentId: string) {
    return this.tx.withTx(async (tx) => {
      const intent = await this.find(tx, intentId, true);
      const provider = providerOf(intent.method);
      if (!provider) throw new AppError('invalid', 'Cash and bank payments are recorded by hand, not sent to a provider.');
      if (intent.method !== 'card' && intent.purpose !== 'refund' && !intent.metadata.phone) throw new AppError('invalid', 'A phone number is needed for mobile money.');
      assertMove(intent.status, 'pending', intent.direction);
      const attemptId = uuidv7();
      const { companyId, userId } = CompanyContext.require();
      await tx.insert(paymentAttempts).values({ id: attemptId, companyId, createdBy: userId, intentId, provider });
      const [row] = await tx
        .update(paymentIntents)
        .set({ status: 'pending', provider, providerRef: null, expiresAt: new Date(this.clock.now().getTime() + EXPIRY_MS) })
        .where(eq(paymentIntents.id, intentId))
        .returning();
      await this.outbox.enqueue(tx, { type: 'payment.send', payload: { intentId, attemptId } });
      await this.outbox.enqueue(tx, { type: 'payment.poll', payload: { attemptId, n: 1 }, availableAt: new Date(this.clock.now().getTime() + pollDelayMs(1)) });
      return { ...row!, attemptId };
    });
  }

  private attempt(tx: Tx, attemptId: string) {
    return tx.select().from(paymentAttempts).where(eq(paymentAttempts.id, attemptId));
  }

  /** Worker. A thrown call is retried by the queue with the same reference, which the provider de-duplicates. */
  async send(intentId: string, attemptId: string) {
    const loaded = await this.tx.withTx(async (tx) => {
      const [attempt] = await this.attempt(tx, attemptId);
      const intent = await this.find(tx, intentId);
      if (!attempt || attempt.providerRef || intent.status !== 'pending') return undefined;
      const [original] = intent.purpose === 'refund' ? [await this.find(tx, intent.subjectId!)] : [];
      return { intent, attempt, original };
    });
    if (!loaded) return;
    const { intent, attempt, original } = loaded;
    const { adapter, mode } = await this.providers.payment(attempt.provider as ProviderName);
    const m = intent.metadata;
    const base = { reference: attemptId, amount: intent.amount, currency: intent.currency };
    const result =
      intent.purpose === 'refund'
        ? await adapter.refund({ ...base, phone: m.phone ?? '', originalRef: original!.providerRef! })
        : intent.direction === 'in'
          ? await adapter.collect({ ...base, phone: m.phone, email: m.email, name: m.name, returnUrl: m.returnUrl ?? this.config.get('APP_ORIGIN', { infer: true }) })
          : await adapter.payout({ ...base, phone: m.phone! });
    await this.tx.withTx(async (tx) => {
      await tx.update(paymentAttempts).set({ providerRef: result.providerRef }).where(eq(paymentAttempts.id, attemptId));
      await tx
        .update(paymentIntents)
        .set({ providerRef: result.providerRef, ...(result.redirectUrl && { metadata: { ...m, redirectUrl: result.redirectUrl } }) })
        .where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.status, 'pending')));
      await this.settle(tx, attempt, result);
      if (mode === 'sim') {
        const delay = (adapter as unknown as SimulatorProvider).delayMs;
        await this.outbox.enqueue(tx, { type: 'payment.sim-webhook', payload: { provider: attempt.provider, reference: attemptId }, availableAt: new Date(this.clock.now().getTime() + delay + 500) });
      }
    });
  }

  /** Asks the provider what happened. The webhook body is never trusted for the outcome. */
  async check(attemptId: string): Promise<IntentStatus | undefined> {
    const loaded = await this.tx.withTx(async (tx) => {
      const [attempt] = await this.attempt(tx, attemptId);
      return attempt && { attempt, intent: await this.find(tx, attempt.intentId) };
    });
    if (!loaded) return;
    const { attempt, intent } = loaded;
    if (attempt.status === 'succeeded') return intent.status;
    const { adapter, mode } = await this.providers.payment(attempt.provider as ProviderName);
    // Real providers know our reference; a simulated one is unknown until it was sent.
    const providerRef = attempt.providerRef ?? (mode === 'sim' ? undefined : attempt.id);
    if (!providerRef) return intent.status;
    const result = await adapter.status(providerRef, kindOf(intent));
    return this.tx.withTx((tx) => this.settle(tx, attempt, result));
  }

  private async settle(tx: Tx, attempt: Attempt, result: ProviderResult): Promise<IntentStatus> {
    if (result.status === 'pending') return (await this.find(tx, attempt.intentId)).status;
    if (result.status === 'succeeded') {
      if (result.card) {
        const intent = await this.find(tx, attempt.intentId);
        if (intent.metadata.saveCard && intent.partyId) await this.methods.save(intent.partyId, { kind: 'card', value: result.card.token, last4: result.card.last4, label: result.card.brand });
      }
      const row = await this.markSucceeded(attempt.intentId, { providerRef: result.providerRef, attemptId: attempt.id, fee: result.fee });
      await tx.update(paymentAttempts).set({ status: 'succeeded', providerRef: result.providerRef }).where(eq(paymentAttempts.id, attempt.id));
      return row.status;
    }
    await tx.update(paymentAttempts).set({ status: 'failed', error: result.reason?.slice(0, 300) }).where(eq(paymentAttempts.id, attempt.id));
    const [latest] = await tx.select({ id: paymentAttempts.id }).from(paymentAttempts).where(eq(paymentAttempts.intentId, attempt.intentId)).orderBy(desc(paymentAttempts.id)).limit(1);
    // A late failure of an older attempt says nothing about the current one.
    return latest!.id === attempt.id ? this.close(tx, attempt.intentId, 'failed', result.reason) : (await this.find(tx, attempt.intentId)).status;
  }

  private async close(tx: Tx, intentId: string, status: 'failed' | 'expired', reason?: string): Promise<IntentStatus> {
    const intent = await this.find(tx, intentId, true);
    if (intent.status !== 'pending') return intent.status;
    await tx.update(paymentIntents).set({ status, applyError: reason?.slice(0, 300) ?? null }).where(eq(paymentIntents.id, intentId));
    await tx.update(refunds).set({ status }).where(eq(refunds.refundIntentId, intentId));
    await this.record('update', intent, `Payment ${status}${reason ? `: ${reason}` : ''}`);
    if (status === 'failed') await this.purposes.get(intent.purpose).failed?.(tx, intent, reason);
    return status;
  }

  /** Worker fallback for lost webhooks, and expiry. A payout never expires: only the provider can say it failed. */
  async poll(attemptId: string, n: number) {
    if ((await this.check(attemptId)) !== 'pending') return;
    await this.tx.withTx(async (tx) => {
      const [attempt] = await this.attempt(tx, attemptId);
      const intent = await this.find(tx, attempt!.intentId, true);
      if (intent.status !== 'pending') return;
      if (intent.direction === 'in' && intent.expiresAt && intent.expiresAt <= this.clock.now()) {
        await this.close(tx, intent.id, 'expired');
      } else if (n < MAX_POLLS) {
        await this.outbox.enqueue(tx, { type: 'payment.poll', payload: { attemptId, n: n + 1 }, availableAt: new Date(this.clock.now().getTime() + pollDelayMs(n + 1)) });
      } else {
        this.log.warn(`Payment ${intent.id} is still pending after ${n} checks`);
      }
    });
  }

  /* ── success ───────────────────────────────────────────── */

  /** Idempotent. `strict` (staff recording) fails as a whole; provider success is kept even if nothing can claim it. */
  markSucceeded(intentId: string, o: { providerRef?: string; attemptId?: string; fee?: bigint; strict?: boolean } = {}) {
    return this.tx.withTx(async (tx) => {
      const intent = await this.find(tx, intentId, true);
      if (intent.status === 'succeeded') {
        if (o.providerRef && intent.providerRef && o.providerRef !== intent.providerRef) await this.secondPayment(tx, intent, o.providerRef);
        return intent;
      }
      assertMove(intent.status, 'succeeded', intent.direction);
      const accountId = intent.accountId ?? (await accountFor(tx, channelOf(intent)));
      const [paid] = await tx
        .update(paymentIntents)
        .set({
          status: 'succeeded',
          succeededAt: this.clock.now(),
          accountId,
          providerRef: o.providerRef ?? intent.providerRef,
          fee: o.fee ?? 0n,
          applyError: null,
          metadata: { ...intent.metadata, reference: intent.metadata.reference ?? o.attemptId ?? intent.id },
        })
        .where(eq(paymentIntents.id, intentId))
        .returning();
      await tx.update(refunds).set({ status: 'succeeded' }).where(eq(refunds.refundIntentId, intentId));
      await this.record('update', paid!, `Payment of ${paid!.amount} RWF succeeded`);
      const applied = await this.apply(tx, paid!, o.strict);
      if (paid!.fee > 0n) {
        await this.ledger.moveMoney(tx, {
          accountId,
          amount: paid!.fee,
          direction: 'out',
          ledgerCode: LEDGER.bankCharges,
          date: this.clock.today(),
          memo: `Provider fee on ${paid!.metadata.label ?? 'payment'}`,
          source: { type: 'payment-intent', id: intentId },
          counterparty: paid!.provider ?? undefined,
          allowOverdraft: true,
        });
      }
      return applied;
    });
  }

  private async apply(tx: Tx, intent: Intent, strict?: boolean): Promise<Intent> {
    let error: string | undefined;
    try {
      // Savepoint: a refused business write leaves no half-booked record behind.
      await tx.transaction(async () => {
        await this.purposes.get(intent.purpose).apply(tx, intent, actorFor(intent), { method: channelOf(intent), accountId: intent.accountId!, reference: intent.metadata.reference! });
      });
    } catch (e) {
      if (strict || !(e instanceof AppError)) throw e;
      error = e.message;
    }
    // Money moved but nothing claimed it: hold it in suspense so the account balance stays true.
    const suspenseEntryId = error ? (await this.suspense(tx, intent, intent.direction, { type: 'payment-intent', id: intent.id })).entryId : undefined;
    const [row] = await tx
      .update(paymentIntents)
      .set(error ? { applyError: error.slice(0, 300), metadata: { ...intent.metadata, suspenseEntryId } } : { appliedAt: this.clock.now(), applyError: null })
      .where(eq(paymentIntents.id, intent.id))
      .returning();
    if (error) await this.record('update', row!, `Money moved but was not booked: ${error}`);
    return row!;
  }

  private suspense(tx: Tx, intent: Intent, direction: 'in' | 'out', source: { type: string; id: string }) {
    return this.ledger.moveMoney(tx, {
      accountId: intent.accountId!,
      amount: intent.amount,
      direction,
      ledgerCode: LEDGER.suspense,
      date: this.clock.today(),
      memo: `Unclaimed: ${intent.metadata.label ?? 'payment'}`,
      source,
      reference: intent.metadata.reference,
      method: channelOf(intent),
      allowOverdraft: true,
    });
  }

  /** Two attempts of one intent both went through: keep the extra money visible. */
  private async secondPayment(tx: Tx, intent: Intent, providerRef: string) {
    await this.suspense(tx, { ...intent, metadata: { ...intent.metadata, label: `second payment ${providerRef}` } }, intent.direction, { type: 'payment-duplicate', id: intent.id });
    await this.record('update', intent, `Paid a second time (${providerRef}): refund the payer`);
  }

  /* ── staff commands ────────────────────────────────────── */

  /** Cash or a bank transfer seen by a person: same handler path as a provider success. */
  recordManual(user: SessionUser, input: z.output<typeof s.manualSchema>) {
    return this.tx.withTx(async (tx) => {
      let intent = input.intentId
        ? await this.find(tx, input.intentId, true)
        : await this.createIntent(user, { purpose: input.purpose!, subject: input.subject!, amount: input.amount, method: input.channel, accountId: input.accountId });
      this.purposes.get(intent.purpose).authorize(user);
      if (intent.status === 'succeeded') throw new AppError('conflict', 'This payment already succeeded.');
      if (intent.direction === 'out' && intent.status === 'pending') throw new AppError('conflict', 'This payment is being sent by the provider. Wait for it to finish.');
      if (intent.direction === 'out' && intent.createdBy === null) throw new AppError('forbidden', 'This payment needs a staff request.');
      if (input.amount !== undefined && input.amount !== intent.amount) throw new AppError('invalid', 'The amount differs from the payment request.');
      const accountId = input.accountId ?? (await accountFor(tx, input.channel));
      const [account] = await tx.select({ kind: accounts.kind }).from(accounts).where(and(eq(accounts.id, accountId), isNull(accounts.deletedAt)));
      if (account?.kind !== input.channel) throw new AppError('invalid', `Choose a ${input.channel} account for this payment.`);
      await tx
        .update(paymentIntents)
        .set({ method: 'manual', provider: 'manual', accountId, metadata: { ...intent.metadata, channel: input.channel, reference: input.reference ?? intent.id } })
        .where(eq(paymentIntents.id, intent.id));
      intent = await this.markSucceeded(intent.id, { providerRef: input.reference, strict: true });
      return intent;
    });
  }

  cancel(intentId: string) {
    return this.tx.withTx(async (tx) => {
      const intent = await this.find(tx, intentId, true);
      assertMove(intent.status, 'cancelled', intent.direction);
      const [row] = await tx.update(paymentIntents).set({ status: 'cancelled' }).where(eq(paymentIntents.id, intentId)).returning();
      await tx.update(refunds).set({ status: 'cancelled' }).where(eq(refunds.refundIntentId, intentId));
      await this.record('update', row!, 'Cancelled a payment request');
      return row!;
    });
  }

  /** Failed or expired: ask the provider again. Unclaimed money: try to book it again. */
  retry(user: SessionUser, intentId: string) {
    return this.tx.withTx(async (tx) => {
      const intent = await this.find(tx, intentId, true);
      this.purposes.get(intent.purpose).authorize(user);
      if (intent.status !== 'succeeded') return this.start(intentId);
      if (intent.appliedAt) throw new AppError('conflict', 'This payment is already booked.');
      if (intent.metadata.suspenseEntryId) await this.ledger.reverse(tx, intent.metadata.suspenseEntryId, 'Booking the payment again');
      return this.apply(tx, intent, true);
    });
  }

  refund(user: SessionUser, intentId: string, input: z.output<typeof s.refundSchema>) {
    this.purposes.get('refund').authorize(user);
    return this.tx.withTx(async (tx) => {
      const original = await this.find(tx, intentId, true);
      if (original.status !== 'succeeded' || original.direction !== 'in') throw new AppError('conflict', 'Only money received can be refunded.');
      const [{ done }] = await tx
        .select({ done: sql<string>`coalesce(sum(${refunds.amount}), 0)` })
        .from(refunds)
        .where(and(eq(refunds.intentId, intentId), ne(refunds.status, 'failed'), ne(refunds.status, 'cancelled'), ne(refunds.status, 'expired')));
      const amount = input.amount ?? original.amount - BigInt(done);
      if (amount <= 0n || BigInt(done) + amount > original.amount) throw new AppError('invalid', 'That is more than what is left to refund.');
      if (original.method === 'airtel' && amount !== original.amount) throw new AppError('invalid', 'Airtel only refunds the whole payment.');
      const viaProvider = !!providerOf(original.method) && !!original.providerRef;
      const refund = await this.createIntent(user, {
        purpose: 'refund',
        subject: { type: 'payment-intent', id: intentId },
        amount,
        method: viaProvider ? original.method : channelOf(original) === 'cash' ? 'cash' : 'bank',
        accountId: original.accountId ?? undefined,
      });
      const { companyId, userId } = CompanyContext.require();
      await tx.insert(refunds).values({ companyId, createdBy: userId, intentId, refundIntentId: refund.id, amount, reason: input.reason });
      return viaProvider ? this.start(refund.id) : refund;
    });
  }

  /** "Pay now" after approval: the server decides the amount and the provider gives the reference. */
  async payNow(user: SessionUser, type: 'payout' | 'requisition', ref: string, input: z.output<typeof s.payNowSchema>, subjectId: (tx: Tx) => Promise<string>) {
    return this.tx.withTx(async (tx) => {
      const id = await subjectId(tx);
      let saved: Awaited<ReturnType<PaymentMethodsService['resolve']>> | undefined;
      if (input.methodId) {
        saved = await this.methods.resolve(input.methodId);
        const payees = await this.methods.forPayee(await this.payeeOf(tx, type, id));
        if (!payees.items.some((m) => m.id === saved!.id)) throw new AppError('forbidden', 'That method does not belong to the person being paid.');
        const fits = saved.kind === 'bank' ? input.method === 'bank' : saved.kind === input.method;
        if (!fits) throw new AppError('invalid', `That saved method is ${saved.kind}.`);
      }
      const wallet = saved && saved.kind !== 'bank';
      const intent = await this.createIntent(user, {
        purpose: 'payout',
        subject: { type, id },
        method: input.method,
        phone: wallet ? saved!.value : input.phone,
        savedPhone: wallet,
        accountId: input.accountId,
      });
      // Bank and cash have no provider: they wait for record-manual with the real reference.
      if (providerOf(intent.method)) return this.start(intent.id);
      // The person making the transfer needs the account to send to.
      return saved ? { ...intent, payTo: { bank: saved.bank, account: saved.value } } : intent;
    });
  }

  /** Who a payout or request is to, for finding their saved methods. */
  async payeeOf(tx: Tx, type: 'payout' | 'requisition', id: string): Promise<{ partyId?: string | null; name?: string }> {
    if (type === 'requisition') {
      const [r] = await tx.select({ payee: requisitions.payee }).from(requisitions).where(eq(requisitions.id, id));
      return r?.payee ?? {};
    }
    const [p] = await tx.select({ partyId: landlords.partyId, name: landlords.name }).from(payouts).innerJoin(landlords, eq(landlords.id, payouts.landlordId)).where(eq(payouts.id, id));
    return p ?? {};
  }

  /** A buyer without an account tries their own failed payment again (the checkout token proves it is theirs). */
  payAgain(intentId: string, input: { method: 'momo' | 'airtel' | 'card'; phone: string }) {
    return this.tx.withTx(async (tx) => {
      const intent = await this.find(tx, intentId, true);
      if (intent.direction !== 'in') throw new AppError('forbidden', 'This payment is not yours to make.');
      if (!['created', 'failed', 'expired'].includes(intent.status)) throw new AppError('conflict', intent.status === 'pending' ? 'A payment is still waiting for your approval on the phone.' : `This payment is ${intent.status}.`);
      await tx.update(paymentIntents).set({ method: input.method, metadata: { ...intent.metadata, phone: input.phone } }).where(eq(paymentIntents.id, intentId));
      await this.start(intentId);
    });
  }

  /* ── account (outside parties) ─────────────────────────── */

  listForParty(partyId: string, q: z.output<typeof s.accountListQuery>) {
    const after = q.cursor ? decodeCursor(q.cursor, z_uuid) : undefined;
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select()
        .from(paymentIntents)
        .where(and(eq(paymentIntents.partyId, partyId), q.status ? eq(paymentIntents.status, q.status) : undefined, after ? lt(paymentIntents.id, after) : undefined))
        .orderBy(desc(paymentIntents.id))
        .limit(q.limit + 1);
      const page = toPage(rows, q.limit, (r) => r.id);
      return { ...page, items: page.items.map(publicView) };
    });
  }

  private async ofParty(tx: Tx, partyId: string, intentId: string) {
    const [row] = await tx.select().from(paymentIntents).where(and(eq(paymentIntents.id, intentId), eq(paymentIntents.partyId, partyId), isNotNull(paymentIntents.partyId)));
    if (!row) throw new AppError('not-found', 'Payment not found.');
    return row;
  }

  getForParty(partyId: string, intentId: string) {
    return this.tx.withTx(async (tx) => publicView(await this.ofParty(tx, partyId, intentId)));
  }

  payForParty(partyId: string, intentId: string, input: z.output<typeof s.accountPaySchema>) {
    return this.tx.withTx(async (tx) => {
      const intent = await this.ofParty(tx, partyId, intentId);
      if (intent.direction !== 'in') throw new AppError('forbidden', 'This payment is not yours to make.');
      const saved = input.methodId ? await this.methods.resolve(input.methodId, partyId) : undefined;
      if (saved && saved.kind !== input.method) throw new AppError('invalid', `That saved method is ${saved.kind}.`);
      const phone = saved && saved.kind !== 'card' ? saved.value : input.phone;
      await tx
        .update(paymentIntents)
        .set({ method: input.method, metadata: { ...intent.metadata, phone: phone ?? intent.metadata.phone, saveCard: input.saveCard } })
        .where(eq(paymentIntents.id, intentId));
      return publicView(await this.start(intentId));
    });
  }

  private async simulateWebhook(provider: string, reference: string) {
    const raw = JSON.stringify({ reference, sentAt: this.clock.now().toISOString() });
    const res = await fetch(`http://127.0.0.1:${this.config.get('PORT', { infer: true })}/api/hooks/${provider}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', [SIM_HEADER]: this.providers.simulator().sign(raw) },
      body: raw,
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) throw new Error(`Simulated webhook refused (${res.status})`);
  }

  private record(action: 'create' | 'update', intent: Intent, summary: string) {
    return this.audit.record({ action, entity: 'payment-intent', entityId: intent.id, entityRef: intent.metadata.label, summary });
  }
}

/** What the payer may see: no internal notes, accounts or errors. */
export const publicView = (i: Intent) => ({
  id: i.id,
  purpose: i.purpose,
  label: i.metadata.label,
  amount: i.amount,
  currency: i.currency,
  method: i.method,
  status: i.status,
  redirectUrl: i.status === 'pending' ? i.metadata.redirectUrl : undefined,
  expiresAt: i.expiresAt,
  succeededAt: i.succeededAt,
  createdAt: i.createdAt,
});
