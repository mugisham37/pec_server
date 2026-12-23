import { Body, Controller, Get, Header, Headers, HttpCode, Param, Post, Query, Req, UseInterceptors } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { Throttle } from '@nestjs/throttler';
import type { IncomingMessage } from 'node:http';
import { z } from 'zod';
import { PublicCompanyInterceptor } from '../../checkout/public-company.interceptor.js';
import type { Env } from '../../config/env.js';
import { Can, CurrentUser, Public } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { AppError } from '../../shared/errors.js';
import { offsetOf, toPage } from '../../shared/pagination.js';
import { listQuery, type ListPage, type ListQuery } from './page.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { CatalogueService } from './catalogue.service.js';
import { FulfilmentService, proofBody } from './fulfilment.service.js';
import type { Body as Form, Section } from './kit.js';
import { PosService, saleBody } from './pos.service.js';
import { PurchasingService } from './purchasing.service.js';
import { TradeService } from './trade.service.js';

const key = z.string().max(80);
const form = z.record(z.string(), z.unknown()).default({});

/** Till, rider run and the retail screens. One generic list/create/command surface for the screens. */
@Controller('retail')
export class RetailController {
  private readonly sections: Record<string, Section>;

  constructor(
    catalogue: CatalogueService,
    private readonly pos: PosService,
    private readonly fulfilment: FulfilmentService,
    purchasing: PurchasingService,
    trade: TradeService,
  ) {
    this.sections = {
      categories: catalogue.categories,
      catalogue: catalogue.details,
      reviews: catalogue.reviews,
      'till-sales': pos.sales,
      'till-shifts': pos.shifts,
      'till-discounts': pos.discounts,
      'gift-cards': pos.giftCards,
      'business-accounts': trade.accounts,
      quotes: trade.quotes,
      claims: trade.claims,
      channels: trade.channels,
      promotions: trade.promotions,
      'price-lists': trade.priceLists,
      fulfilment: fulfilment.queue,
      'cod-cash': fulfilment.cod,
      zones: fulfilment.zones,
      reorder: purchasing.reorder,
      ageing: purchasing.ageing,
      transfers: purchasing.transfers,
      counts: purchasing.counts,
      batches: purchasing.batches,
      serials: purchasing.serials,
      settings: purchasing.settings,
      rfqs: purchasing.rfqs,
      'supplier-invoices': purchasing.invoices,
      'landed-costs': purchasing.landed,
      'supplier-returns': purchasing.supplierReturns,
      'supplier-performance': purchasing.performance,
    };
  }

  private section(name: string) {
    const s = Object.hasOwn(this.sections, name) ? this.sections[name] : undefined;
    if (!s) throw new AppError('not-found', 'Not found.');
    return s;
  }

  @Get('till')
  @Can('ecommerce', 'view')
  till(@CurrentUser() me: SessionUser) {
    return this.pos.till(me);
  }

  @Get('till/catalogue')
  @Can('ecommerce', 'view')
  tillCatalogue() {
    return this.pos.catalogue();
  }

  @Get('till/customer/:phone')
  @Can('ecommerce', 'edit')
  customer(@Param('phone', { schema: key }) phone: string) {
    return this.pos.lookup(phone);
  }

  @Post('till/open')
  @Can('ecommerce', 'edit')
  @Idempotent()
  open(@CurrentUser() me: SessionUser, @Body({ schema: form }) body: Form) {
    return this.pos.open(me, body);
  }

  @Post('till/close')
  @Can('ecommerce', 'edit')
  @Idempotent()
  close(@CurrentUser() me: SessionUser, @Body({ schema: form }) body: Form) {
    return this.pos.close(me, body);
  }

  @Post('till/discounts')
  @Can('ecommerce', 'edit')
  @Idempotent()
  discount(@CurrentUser() me: SessionUser, @Body({ schema: form }) body: Form) {
    return this.pos.requestDiscount(me, body);
  }

  @Post('till/sales')
  @Can('ecommerce', 'create')
  @Idempotent()
  sell(@CurrentUser() me: SessionUser, @Body({ schema: saleBody }) body: z.output<typeof saleBody>) {
    return this.pos.sell(me, body);
  }

  @Get('riders')
  @Can('ecommerce', 'view')
  riders() {
    return this.fulfilment.riders();
  }

  @Get('my-run')
  @Can('ecommerce', 'view')
  run(@CurrentUser() me: SessionUser) {
    return this.fulfilment.run(me);
  }

  @Post('my-run/:ref/deliver')
  @Can('ecommerce', 'edit')
  @Idempotent()
  deliver(@CurrentUser() me: SessionUser, @Param('ref', { schema: key }) ref: string, @Body({ schema: proofBody }) body: z.output<typeof proofBody>) {
    return this.fulfilment.deliver(me, ref, body);
  }

  @Post('my-run/:ref/fail')
  @Can('ecommerce', 'edit')
  @Idempotent()
  fail(@CurrentUser() me: SessionUser, @Param('ref', { schema: key }) ref: string, @Body({ schema: form }) body: Form) {
    return this.fulfilment.failDelivery(me, ref, body);
  }

  @Get(':section')
  @Can('ecommerce', 'view')
  async list(@CurrentUser() me: SessionUser, @Param('section', { schema: key }) section: string, @Query({ schema: listQuery }) q: ListQuery): Promise<ListPage> {
    const rows = await this.section(section).list(me, q);
    if (!Array.isArray(rows)) return rows;
    // Setup and computed lists are short: search and slice in memory, with an offset cursor.
    const needle = q.q?.toLowerCase();
    const hit = needle ? rows.filter((r) => Object.values(r).some((v) => String(v ?? '').toLowerCase().includes(needle))) : rows;
    const from = offsetOf(q.cursor);
    return { ...toPage(hit.slice(from, from + q.limit + 1), q.limit, () => from + q.limit), total: hit.length, sortable: [] };
  }

  @Post(':section')
  @Can('ecommerce', 'edit')
  @Idempotent()
  async create(@CurrentUser() me: SessionUser, @Param('section', { schema: key }) section: string, @Body({ schema: form }) body: Form) {
    const create = this.section(section).create;
    if (!create) throw new AppError('not-found', 'Not found.');
    return (await create(me, body)) ?? { ok: true };
  }

  @Post(':section/:id/:verb')
  @Can('ecommerce', 'edit')
  @Idempotent()
  async act(@CurrentUser() me: SessionUser, @Param('section', { schema: key }) section: string, @Param('id', { schema: key }) id: string, @Param('verb', { schema: key }) verb: string, @Body({ schema: form }) body: Form) {
    const verbs = this.section(section).verbs ?? {};
    if (!Object.hasOwn(verbs, verb)) throw new AppError('not-found', 'Not found.');
    return (await verbs[verb]!(me, id, body)) ?? { ok: true };
  }
}

@Public()
@UseInterceptors(PublicCompanyInterceptor)
@Controller('api/public/v1')
export class RetailPublicController {
  constructor(
    private readonly catalogue: CatalogueService,
    private readonly fulfilment: FulfilmentService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  @Get('shop/products/:slug')
  product(@Param('slug', { schema: key }) slug: string) {
    return this.catalogue.publicProduct(slug);
  }

  @Get('shop/zones')
  zones() {
    return this.fulfilment.publicZones();
  }

  @Get('shop/feed.csv')
  @Header('content-type', 'text/csv; charset=utf-8')
  feed() {
    return this.catalogue.feed(this.config.get('APP_ORIGIN', { infer: true }));
  }

  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  @Get('track/:code')
  track(@Param('code', { schema: z.uuid() }) code: string) {
    return this.fulfilment.track(code);
  }
}

@Controller('api/hooks')
export class RetailHooksController {
  constructor(private readonly trade: TradeService) {}

  @Public()
  @HttpCode(200)
  @Post('whatsapp-orders/:company')
  receive(@Param('company', { schema: key }) company: string, @Headers('x-hub-signature-256') signature: string | undefined, @Req() req: IncomingMessage & { rawBody?: Buffer }) {
    return this.trade.whatsappOrder(company, signature, req.rawBody?.toString('utf8') ?? '');
  }
}
