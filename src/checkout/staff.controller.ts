import { Body, Controller, Get, Headers, Param, Patch, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import { assertEvents } from '../events/context.js';
import { orderSchema, type OrderInput } from '../events/events.schemas.js';
import { allow } from '../ecommerce/access.js';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import * as s from './checkout.schemas.js';
import { CheckoutService } from './checkout.service.js';
import { SellingService } from './selling.service.js';

/** Tills (POS, box office, agents) use the same checkout; selling rights depend on what is in the cart. */
const sell = (me: SessionUser, cart: { lines: { type: string }[]; channel: string }) => {
  for (const l of cart.lines) l.type === 'variant' ? allow(me, 'edit') : assertEvents(me, 'sell');
};
const till = <T extends { channel: z.output<typeof s.channel> }>(cart: T) => ({ ...cart, channel: cart.channel === 'web' ? ('pos' as const) : cart.channel });

@Controller()
export class SellingController {
  constructor(
    private readonly selling: SellingService,
    private readonly checkout: CheckoutService,
  ) {}

  @Get('promotions')
  @Can('ecommerce', 'view')
  promotions() {
    return this.selling.listPromotions();
  }

  @Post('promotions')
  @Can('ecommerce', 'edit')
  createPromotion(@Body({ schema: s.promotionBody }) body: z.output<typeof s.promotionBody>) {
    return this.selling.savePromotion(body);
  }

  @Put('promotions/:id')
  @Can('ecommerce', 'edit')
  updatePromotion(@Param('id', { schema: s.idParam }) id: string, @Body({ schema: s.promotionBody }) body: z.output<typeof s.promotionBody>, @Headers('if-match') match?: string) {
    return this.selling.savePromotion(body, id, ifMatch(match));
  }

  @Get('price-lists')
  @Can('ecommerce', 'view')
  priceLists() {
    return this.selling.listPriceLists();
  }

  @Post('price-lists')
  @Can('ecommerce', 'edit')
  createPriceList(@Body({ schema: s.priceListBody }) body: z.output<typeof s.priceListBody>) {
    return this.selling.savePriceList(body);
  }

  @Put('price-lists/:id')
  @Can('ecommerce', 'edit')
  updatePriceList(@Param('id', { schema: s.idParam }) id: string, @Body({ schema: s.priceListBody }) body: z.output<typeof s.priceListBody>, @Headers('if-match') match?: string) {
    return this.selling.savePriceList(body, id, ifMatch(match));
  }

  @Patch('events/:slug/waiting-room')
  @Can('events', 'edit')
  waitingRoom(@Param('slug', { schema: s.slugParam }) slug: string, @Body({ schema: s.waitingRoomBody }) body: z.output<typeof s.waitingRoomBody>) {
    return this.selling.setWaitingRoom(slug, body.size);
  }

  /** The box-office counter: one request that prices, checks and settles. */
  @Post('events/:slug/orders')
  @Idempotent()
  @Can('events', 'sell')
  sellAtTill(@CurrentUser() me: SessionUser, @Param('slug', { schema: s.slugParam }) slug: string, @Body({ schema: orderSchema }) body: OrderInput) {
    return this.checkout.sellAtTill(me, slug, body);
  }

  @Post('checkout/price')
  @SignedIn()
  price(@CurrentUser() me: SessionUser, @Body({ schema: s.cartBody }) body: z.output<typeof s.cartBody>) {
    sell(me, body);
    return this.checkout.price(till(body));
  }

  @Post('checkout/hold')
  @SignedIn()
  @Idempotent()
  hold(@CurrentUser() me: SessionUser, @Body({ schema: s.holdBody }) body: z.output<typeof s.holdBody>) {
    sell(me, body);
    return this.checkout.hold(till(body));
  }

  @Post('checkout/orders')
  @SignedIn()
  @Idempotent()
  order(@CurrentUser() me: SessionUser, @Body({ schema: s.orderBody }) body: z.output<typeof s.orderBody>) {
    sell(me, body);
    return this.checkout.createOrder(till(body));
  }
}
