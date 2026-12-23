import { Body, Controller, Get, Param, Post } from '@nestjs/common';
import * as cs from '../../checkout/checkout.schemas.js';
import { CheckoutService } from '../../checkout/checkout.service.js';
import { AccountContext } from '../../parties/account/account.context.js';
import { z } from 'zod';
import { AccountRoute } from '../../shared/auth/decorators.js';
import { AppError } from '../../shared/errors.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { AccountRetailService } from './account.service.js';
import type { Body as Form } from './kit.js';

const key = z.string().max(80);
const form = z.record(z.string(), z.unknown()).default({});

/** S117–S124: the signed-in customer's or supplier's own records. */
@AccountRoute()
@Controller('api/account/v1')
export class RetailAccountController {
  constructor(private readonly account: AccountRetailService) {}

  /** Section names are unique across the two areas, so the name alone picks the handler. */
  private find(name: string) {
    if (!Object.hasOwn(this.account.sections, name)) throw new AppError('not-found', 'Not found.');
    return this.account.sections[name]!;
  }

  @Get(['customer/:section', 'supplier/:section'])
  async list(@Param('section', { schema: key }) section: string) {
    return { items: await this.find(section).list(), nextCursor: null };
  }

  @Get(['customer/:section/:id', 'supplier/:section/:id'])
  async one(@Param('section', { schema: key }) section: string, @Param('id', { schema: key }) id: string) {
    const row = (await this.find(section).list()).find((r) => r.id === id);
    if (!row) throw new AppError('not-found', 'Not found.');
    return row;
  }

  @Post(['customer/:section', 'supplier/:section'])
  @Idempotent()
  async create(@Param('section', { schema: key }) section: string, @Body({ schema: form }) body: Form) {
    const create = this.find(section).create;
    if (!create) throw new AppError('not-found', 'Not found.');
    return (await create(body)) ?? { ok: true };
  }

  @Post(['customer/:section/:id/:verb', 'supplier/:section/:id/:verb'])
  @Idempotent()
  async act(@Param('section', { schema: key }) section: string, @Param('id', { schema: key }) id: string, @Param('verb', { schema: key }) verb: string, @Body({ schema: form }) body: Form) {
    const verbs = this.find(section).verbs ?? {};
    if (!Object.hasOwn(verbs, verb)) throw new AppError('not-found', 'Not found.');
    return (await verbs[verb]!(id, body)) ?? { ok: true };
  }
}

/** Checkout for a signed-in buyer: the only place loyalty points can be spent online. */
@AccountRoute()
@Controller('api/account/v1/checkout')
export class AccountCheckoutController {
  constructor(
    private readonly checkout: CheckoutService,
    private readonly account: AccountRetailService,
  ) {}

  @Get('balance')
  balance() {
    return this.account.balance();
  }

  @Post('price')
  price(@Body({ schema: cs.cartBody }) body: z.output<typeof cs.cartBody>) {
    return this.checkout.price(web(body), { partyId: AccountContext.require().partyId });
  }

  @Post('orders')
  @Idempotent()
  order(@Body({ schema: cs.orderBody }) body: z.output<typeof cs.orderBody>) {
    return this.checkout.createOrder(web(body), { partyId: AccountContext.require().partyId });
  }
}

const web = <T extends { channel: string; partyId?: string }>(cart: T) => ({ ...cart, channel: 'web' as const, partyId: undefined });
