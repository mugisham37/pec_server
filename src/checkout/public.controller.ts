import { Body, Controller, Get, Param, Post, Query, UseInterceptors } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import type { z } from 'zod';
import { Public } from '../shared/auth/decorators.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { CatalogService } from './catalog.service.js';
import * as s from './checkout.schemas.js';
import { CheckoutService } from './checkout.service.js';
import { PublicCompanyInterceptor } from './public-company.interceptor.js';
import { WaitingRoom } from './waiting-room.js';

const Slug = () => Param('slug', { schema: s.slugParam });
/** The public site sells only as `web`; staff channels need the staff API. */
const web = <T extends { channel: string; partyId?: string }>(cart: T) => ({ ...cart, channel: 'web' as const, partyId: undefined });

@Public()
@UseInterceptors(PublicCompanyInterceptor)
@Controller('api/public/v1')
export class PublicController {
  constructor(
    private readonly catalog: CatalogService,
    private readonly checkout: CheckoutService,
    private readonly room: WaitingRoom,
  ) {}

  @Get('catalog/categories')
  categories() {
    return this.catalog.categories();
  }

  @Get('catalog/products')
  products(@Query({ schema: s.catalogQuery }) q: z.output<typeof s.catalogQuery>) {
    return this.catalog.products(q);
  }

  @Get('catalog/products/:slug')
  product(@Slug() slug: string) {
    return this.catalog.product(slug);
  }

  @Get('events')
  events() {
    return this.catalog.events();
  }

  @Get('events/:slug')
  event(@Slug() slug: string, @Query('code') code?: string) {
    return this.catalog.event(slug, code?.slice(0, 40));
  }

  @Get('events/:slug/availability')
  availability(@Slug() slug: string) {
    return this.catalog.tickets(slug);
  }

  @Get('events/:slug/seats')
  seats(@Slug() slug: string) {
    return this.catalog.seats(slug);
  }

  @Post('queue/:slug')
  async join(@Slug() slug: string) {
    const ev = await this.catalog.queueOf(slug);
    if (!ev.size) return { status: 'open' as const };
    const token = await this.room.join(ev.id);
    return { token, ...(await this.room.status(ev.id, ev.size, token)) };
  }

  @Get('queue/:slug')
  async queue(@Slug() slug: string, @Query({ schema: s.queueQuery }) q: z.output<typeof s.queueQuery>) {
    const ev = await this.catalog.queueOf(slug);
    return ev.size ? this.room.status(ev.id, ev.size, q.token) : { status: 'open' as const };
  }

  @Post('checkout/price')
  price(@Body({ schema: s.cartBody }) body: z.output<typeof s.cartBody>) {
    return this.checkout.price(web(body));
  }

  @Post('checkout/hold')
  @Idempotent()
  hold(@Body({ schema: s.holdBody }) body: z.output<typeof s.holdBody>) {
    return this.checkout.hold(web(body));
  }

  @Post('checkout/release')
  release(@Body({ schema: s.releaseBody }) body: z.output<typeof s.releaseBody>) {
    return this.checkout.release(body.token);
  }

  @Get('checkout/orders/:token')
  status(@Param('token', { schema: s.idParam }) token: string) {
    return this.checkout.status(token);
  }

  @Post('checkout/orders/:token/retry')
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  retry(@Param('token', { schema: s.idParam }) token: string, @Body({ schema: s.retryBody }) body: z.output<typeof s.retryBody>) {
    return this.checkout.retryPayment(token, body);
  }

  @Post('checkout/orders')
  @Idempotent()
  order(@Body({ schema: s.orderBody }) body: z.output<typeof s.orderBody>) {
    return this.checkout.createOrder(web(body));
  }
}
