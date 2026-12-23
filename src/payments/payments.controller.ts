import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import { leases, payouts } from '../database/schema/real-estate.js';
import { requisitions } from '../database/schema/operations.js';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { AccountContext } from '../parties/account/account.context.js';
import { byKey } from '../real-estate/common.js';
import * as re from '../real-estate/real-estate.schemas.js';
import { AccountRoute, Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { Returns } from '../shared/openapi-response.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { PaymentMethodsService } from './methods.service.js';
import * as s from './payments.schemas.js';
import { PaymentsService } from './payments.service.js';
import type { Intent } from './purpose.js';

/** Staff. `@Can` is the coarse gate; each purpose handler checks the module that owns the record. */
@Controller('payment-intents')
export class PaymentIntentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @Can('transactions', 'view')
  list(@Query({ schema: s.listQuery }) query: z.output<typeof s.listQuery>) {
    return this.payments.list(query);
  }

  @Get(':id')
  @Can('transactions', 'view')
  get(@Param('id', { schema: s.id }) id: string) {
    return this.payments.get(id);
  }

  @Post()
  @Can('transactions', 'create')
  @Idempotent()
  async create(@CurrentUser() me: SessionUser, @Body({ schema: s.createSchema }) { start, ...body }: z.output<typeof s.createSchema>) {
    const intent = await this.payments.createIntent(me, body);
    return start && body.method !== 'bank' && body.method !== 'cash' ? this.payments.start(intent.id) : intent;
  }

  @Post('record-manual')
  @HttpCode(200)
  @Can('transactions', 'create')
  @Idempotent()
  manual(@CurrentUser() me: SessionUser, @Body({ schema: s.manualSchema }) body: z.output<typeof s.manualSchema>) {
    return this.payments.recordManual(me, body);
  }

  @Post(':id/cancel')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  cancel(@Param('id', { schema: s.id }) id: string) {
    return this.payments.cancel(id);
  }

  @Post(':id/retry')
  @HttpCode(200)
  @Can('transactions', 'create')
  @Idempotent()
  retry(@CurrentUser() me: SessionUser, @Param('id', { schema: s.id }) id: string) {
    return this.payments.retry(me, id);
  }

  @Post(':id/refunds')
  @Can('transactions', 'approve')
  @Idempotent()
  refund(@CurrentUser() me: SessionUser, @Param('id', { schema: s.id }) id: string, @Body({ schema: s.refundSchema }) body: z.output<typeof s.refundSchema>) {
    return this.payments.refund(me, id, body);
  }
}

/** "Pay now" on an approved payout or request. */
@Controller()
export class PayNowController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly methods: PaymentMethodsService,
    private readonly tx: TxService,
  ) {}

  @Get('payouts/:ref/pay-methods')
  @Returns(s.payeeMethodList)
  @Can('transactions', 'create')
  async payoutMethods(@Param('ref', { schema: re.ref }) ref: string) {
    return this.methods.forPayee(await this.tx.withTx(async (tx) => this.payments.payeeOf(tx, 'payout', await this.idOf(payouts, ref)(tx))));
  }

  @Get('requisitions/:ref/pay-methods')
  @Returns(s.payeeMethodList)
  @Can('transactions', 'create')
  async requisitionMethods(@Param('ref', { schema: re.ref }) ref: string) {
    return this.methods.forPayee(await this.tx.withTx(async (tx) => this.payments.payeeOf(tx, 'requisition', await this.idOf(requisitions, ref)(tx))));
  }

  private idOf(table: typeof payouts | typeof requisitions, ref: string) {
    return async (tx: Tx) => {
      const [row] = await tx.select({ id: table.id }).from(table).where(byKey(table, ref));
      if (!row) throw new AppError('not-found', 'Not found.');
      return row.id;
    };
  }

  @Post('payouts/:ref/pay-now')
  @Can('transactions', 'create')
  @Idempotent()
  payout(@CurrentUser() me: SessionUser, @Param('ref', { schema: re.ref }) ref: string, @Body({ schema: s.payNowSchema }) body: z.output<typeof s.payNowSchema>) {
    return this.payments.payNow(me, 'payout', ref, body, this.idOf(payouts, ref));
  }

  @Post('requisitions/:ref/pay-now')
  @Can('transactions', 'edit')
  @Idempotent()
  requisition(@CurrentUser() me: SessionUser, @Param('ref', { schema: re.ref }) ref: string, @Body({ schema: s.payNowSchema }) body: z.output<typeof s.payNowSchema>) {
    return this.payments.payNow(me, 'requisition', ref, body, this.idOf(requisitions, ref));
  }
}

/** Staff: the saved MoMo numbers and bank accounts of a person. */
@Controller('parties/:partyId/payment-methods')
export class PartyMethodsController {
  constructor(private readonly methods: PaymentMethodsService) {}

  @Get()
  @Returns(s.methodList)
  @Can('parties', 'view')
  list(@Param('partyId', { schema: s.id }) partyId: string) {
    return this.methods.list(partyId);
  }

  @Post()
  @Can('parties', 'edit')
  add(@Param('partyId', { schema: s.id }) partyId: string, @Body({ schema: s.methodBody }) body: z.output<typeof s.methodBody>) {
    return this.methods.add(partyId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @Can('parties', 'edit')
  remove(@Param('partyId', { schema: s.id }) partyId: string, @Param('id', { schema: s.id }) id: string) {
    return this.methods.remove(partyId, id);
  }
}

@Controller('api/account/v1/payment-methods')
export class AccountMethodsController {
  constructor(private readonly methods: PaymentMethodsService) {}

  @Get()
  @Returns(s.methodList)
  @AccountRoute()
  list() {
    return this.methods.list(AccountContext.require().partyId);
  }

  @Post()
  @AccountRoute()
  add(@Body({ schema: s.methodBody }) body: z.output<typeof s.methodBody>) {
    return this.methods.add(AccountContext.require().partyId, body);
  }

  @Delete(':id')
  @HttpCode(204)
  @AccountRoute()
  remove(@Param('id', { schema: s.id }) id: string) {
    return this.methods.remove(AccountContext.require().partyId, id);
  }
}

const momoView = (providerRef: string, i: Intent) => ({
  providerRef,
  intentId: i.id,
  status: i.status === 'succeeded' ? ('success' as const) : i.status === 'created' || i.status === 'pending' ? ('pending' as const) : ('failed' as const),
});

/** The old mobile-money routes, now thin wrappers over intents. `providerRef` is the reference the booking carries. */
@Controller()
export class MomoRequestsController {
  constructor(
    private readonly payments: PaymentsService,
    private readonly tx: TxService,
  ) {}

  @Post('leases/:ref/momo-requests')
  @Can('real-estate', 'create')
  @Idempotent()
  async request(@CurrentUser() me: SessionUser, @Param('ref', { schema: re.ref }) ref: string, @Body({ schema: re.momoRequestSchema }) body: re.In<typeof re.momoRequestSchema>) {
    const [lease] = await this.tx.withTx((tx) => tx.select({ id: leases.id }).from(leases).where(byKey(leases, ref)));
    if (!lease) throw new AppError('not-found', 'Lease not found.');
    const intent = await this.payments.createIntent(me, { purpose: 'rent-invoice', subject: { type: 'lease', id: lease.id }, amount: body.amount, method: body.method, phone: body.phone });
    const started = await this.payments.start(intent.id);
    return momoView(started.attemptId, started);
  }

  @Get('momo-requests/:providerRef')
  @Can('real-estate', 'view')
  async status(@Param('providerRef', { schema: s.id }) providerRef: string) {
    return momoView(providerRef, await this.payments.byAttempt(providerRef));
  }
}

/** The outside party's own payments: every query is scoped to `partyId`. */
@Controller('api/account/v1/payments')
export class AccountPaymentsController {
  constructor(private readonly payments: PaymentsService) {}

  @Get()
  @AccountRoute()
  list(@Query({ schema: s.accountListQuery }) query: z.output<typeof s.accountListQuery>) {
    return this.payments.listForParty(AccountContext.require().partyId, query);
  }

  @Get(':id')
  @AccountRoute()
  get(@Param('id', { schema: s.id }) id: string) {
    return this.payments.getForParty(AccountContext.require().partyId, id);
  }

  @Post(':id/pay')
  @HttpCode(200)
  @AccountRoute()
  @Idempotent()
  pay(@Param('id', { schema: s.id }) id: string, @Body({ schema: s.accountPaySchema }) body: z.output<typeof s.accountPaySchema>) {
    return this.payments.payForParty(AccountContext.require().partyId, id, body);
  }
}
