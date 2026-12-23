import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { LeasesService } from './leases.service.js';
import * as s from './real-estate.schemas.js';

@Controller()
export class LeasesController {
  constructor(private readonly service: LeasesService) {}

  @Post('tenants')
  @Can('real-estate', 'create')
  @Idempotent()
  createTenant(@CurrentUser() me: SessionUser, @Body({ schema: s.createTenantSchema }) body: s.In<typeof s.createTenantSchema>) {
    return this.service.createTenant(me, body);
  }

  @Get('tenants/:slug')
  @Can('real-estate', 'view')
  tenant(@Param('slug', { schema: s.slug }) slug: string) {
    return this.service.tenantDetail(slug);
  }

  @Get('tenancies')
  @Can('real-estate', 'view')
  tenancies(@Query({ schema: s.tenanciesQuery }) query: s.In<typeof s.tenanciesQuery>) {
    return this.service.tenancies(query);
  }

  @Get('leases/expiring')
  @Can('real-estate', 'view')
  expiring(@Query({ schema: s.expiringQuery }) query: s.In<typeof s.expiringQuery>) {
    return this.service.expiring(query.days);
  }

  @Get('leases/setup-options')
  @Can('real-estate', 'view')
  setupOptions() {
    return this.service.setupOptions();
  }

  @Get('leases/payable')
  @Can('real-estate', 'view')
  payable(@Query({ schema: s.listQuery }) query: s.In<typeof s.listQuery>) {
    return this.service.payable(query);
  }

  @Post('leases/reminders')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  @Idempotent()
  remind(@CurrentUser() me: SessionUser, @Body({ schema: s.remindSchema }) body: s.In<typeof s.remindSchema>) {
    return this.service.sendReminders(me, body);
  }

  @Post('leases')
  @Can('real-estate', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.createLeaseSchema }) body: s.In<typeof s.createLeaseSchema>) {
    return this.service.create(me, body);
  }

  @Get('leases/:ref')
  @Can('real-estate', 'view')
  get(@Param('ref', { schema: s.ref }) ref: string) {
    return this.service.get(ref);
  }

  @Post('leases/:ref/payments')
  @Can('real-estate', 'create')
  @Idempotent()
  pay(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.paymentSchema }) body: s.In<typeof s.paymentSchema>) {
    return this.service.pay(me, ref, body);
  }

  @Post('leases/:ref/momo-requests')
  @Can('real-estate', 'create')
  @Idempotent()
  momoRequest(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.momoRequestSchema }) body: s.In<typeof s.momoRequestSchema>) {
    return this.service.momoRequest(me, ref, body);
  }

  @Get('momo-requests/:providerRef')
  @Can('real-estate', 'view')
  momoStatus(@Param('providerRef', { schema: s.slug }) providerRef: string, @Query({ schema: s.momoStatusQuery }) query: s.In<typeof s.momoStatusQuery>) {
    return this.service.momoStatus(query.method, providerRef);
  }

  @Post('leases/:ref/renew')
  @Can('real-estate', 'edit')
  @Idempotent()
  renew(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.renewSchema }) body: s.In<typeof s.renewSchema>) {
    return this.service.renew(me, ref, body);
  }

  @Post('leases/:ref/end')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  @Idempotent()
  end(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.endSchema }) body: s.In<typeof s.endSchema>, @Headers('if-match') match?: string) {
    return this.service.end(me, ref, body, ifMatch(match));
  }

  @Get('rent-receipts')
  @Can('real-estate', 'view')
  receipts(@Query({ schema: s.receiptsQuery }) query: s.In<typeof s.receiptsQuery>) {
    return this.service.receipts(query);
  }

  @Get('rent-receipts/:ref')
  @Can('real-estate', 'view')
  receipt(@Param('ref', { schema: s.ref }) ref: string) {
    return this.service.receipt(ref);
  }

  /** Recorder (real-estate:create) within a minute, else transactions:approve: checked in the service. */
  @Post('rent-receipts/:ref/reverse')
  @HttpCode(204)
  @SignedIn()
  @Idempotent()
  reverse(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.reverseSchema }) body: s.In<typeof s.reverseSchema>) {
    return this.service.reverse(me, ref, body.reason);
  }

  @Get('real-estate/arrears')
  @Can('real-estate', 'view')
  arrears(@Query({ schema: s.arrearsQuery }) query: s.In<typeof s.arrearsQuery>) {
    return this.service.arrears(query);
  }

  @Get('real-estate/overview')
  @Can('real-estate', 'view')
  overview(@Query({ schema: s.overviewQuery }) query: s.In<typeof s.overviewQuery>) {
    return this.service.overview(query);
  }
}
