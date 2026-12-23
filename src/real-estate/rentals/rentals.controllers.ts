import { Body, Controller, Get, HttpCode, Param, Post, Query, Req, UseInterceptors } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { PublicCompanyInterceptor } from '../../checkout/public-company.interceptor.js';
import { AccountRoute, Can, CurrentUser, Public } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { StorageService } from '../../shared/storage/storage.service.js';
import { assertRe } from '../common.js';
import { BillingService } from './billing.service.js';
import { applicationBody, landlordLeadBody, listingFilters, MarketService, viewingBody } from './market.service.js';
import { OwnersService } from './owners.service.js';
import { PortalService } from './portal.service.js';
import { listQuery } from './records.js';
import { RentalsService } from './rentals.service.js';
import { TenancyService } from './tenancy.service.js';

const id = z.string().min(1).max(60);
const Id = () => Param('id', { schema: id });
const uuid = z.uuid();
const file = z.object({ mime: z.string().max(100), sizeBytes: z.number().int().positive() });
type Request_ = { ip?: string };

@Controller()
export class RentalsController {
  constructor(
    private readonly rentals: RentalsService,
    private readonly tenancy: TenancyService,
    private readonly billing: BillingService,
    private readonly owners: OwnersService,
    private readonly storage: StorageService,
  ) {}

  @Post('real-estate/uploads')
  @Can('real-estate', 'edit')
  upload(@Body({ schema: file }) body: z.output<typeof file>) {
    return this.storage.presignUpload(body);
  }

  @Post('real-estate/jobs/run')
  @HttpCode(204)
  @Can('real-estate', 'edit')
  async run(@CurrentUser() me: SessionUser) {
    assertRe(me, 'edit');
    await this.rentals.daily();
  }

  @Post('leases/:ref/send-for-signature')
  @Can('real-estate', 'edit')
  @Idempotent()
  send(@CurrentUser() me: SessionUser, @Param('ref', { schema: id }) ref: string) {
    assertRe(me, 'edit');
    return this.tenancy.sendForSignature(me, ref);
  }

  @Post('leases/:ref/activate')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  @Idempotent()
  activate(@CurrentUser() me: SessionUser, @Param('ref', { schema: id }) ref: string) {
    assertRe(me, 'edit');
    return this.tenancy.activate(me, ref);
  }

  @Get('real-estate/statements/:id')
  @Can('real-estate', 'view')
  statement(@Param('id', { schema: uuid }) leaseId: string) {
    return this.billing.statement(leaseId);
  }

  @Get('real-estate/tax-summary/:id')
  @Can('real-estate', 'view')
  tax(@Param('id', { schema: uuid }) landlordId: string, @Query('year', { schema: z.coerce.number().int().min(2020).max(2100) }) year: number) {
    return this.owners.taxSummary(landlordId, year);
  }

  @Get('real-estate/options')
  @Can('real-estate', 'view')
  options() {
    return this.rentals.options();
  }

  @Get('rentals/:kind')
  @Can('real-estate', 'view')
  list(@Param('kind', { schema: id }) kind: string, @Query({ schema: listQuery }) q: z.output<typeof listQuery>) {
    return this.rentals.list(kind, q);
  }

  /** Download links for a record's photos and documents. */
  @Get('rentals/:kind/:id/files')
  @Can('real-estate', 'view')
  files(@Param('kind', { schema: id }) kind: string, @Id() key: string) {
    return this.rentals.files(kind, key);
  }

  @Get('rentals/:kind/:id')
  @Can('real-estate', 'view')
  get(@Param('kind', { schema: id }) kind: string, @Id() key: string) {
    return this.rentals.get(kind, key);
  }

  @Post('rentals/:kind')
  @Can('real-estate', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Param('kind', { schema: id }) kind: string, @Body() body: unknown) {
    return this.rentals.create(me, kind, body);
  }

  /** The exact right (property edit, or Finance for money decisions) is checked per action. */
  @Post('rentals/:kind/:id/:verb')
  @HttpCode(200)
  @Can('real-estate', 'view')
  @Idempotent()
  command(@CurrentUser() me: SessionUser, @Param('kind', { schema: id }) kind: string, @Id() key: string, @Param('verb', { schema: id }) verb: string, @Body() body: unknown) {
    return this.rentals.command(me, kind, key, verb, body);
  }
}

@Public()
@UseInterceptors(PublicCompanyInterceptor)
@Controller('api/public/v1')
export class PublicRentalsController {
  constructor(private readonly market: MarketService) {}

  @Get('listings')
  listings(@Query({ schema: listingFilters }) q: z.output<typeof listingFilters>) {
    return this.market.listings(q);
  }

  @Get('properties/:id')
  property(@Param('id', { schema: uuid }) key: string) {
    return this.market.publicProperty(key);
  }

  @Get('units/:id')
  unit(@Param('id', { schema: uuid }) key: string) {
    return this.market.publicUnit(key);
  }

  @Post('units/:id/uploads')
  @Throttle({ default: { ttl: 60_000, limit: 10 } })
  upload(@Param('id', { schema: uuid }) key: string, @Body({ schema: file }) body: z.output<typeof file>) {
    return this.market.upload(key, body);
  }

  @Get('units/:id/viewing-slots')
  slots(@Param('id', { schema: uuid }) key: string) {
    return this.market.slots(key);
  }

  @Post('units/:id/viewings')
  @Idempotent()
  book(@Param('id', { schema: uuid }) key: string, @Body({ schema: viewingBody }) body: z.output<typeof viewingBody>) {
    return this.market.book(key, body);
  }

  @Post('units/:id/applications')
  @Idempotent()
  apply(@Param('id', { schema: uuid }) key: string, @Body({ schema: applicationBody }) body: z.output<typeof applicationBody>) {
    return this.market.apply(key, body);
  }

  @Get('applications/:id')
  application(@Id() ref: string) {
    return this.market.applicationStatus(ref);
  }

  @Post('leads/landlord')
  @HttpCode(204)
  @Idempotent()
  lead(@Body({ schema: landlordLeadBody }) body: z.output<typeof landlordLeadBody>) {
    return this.market.landlordLead(body);
  }
}

/** `{area}/{section}` lists, `{id}` detail from the list, and `{id}/{verb}` commands (the shape the account screens use). */
@AccountRoute()
@Controller('api/account/v1')
export class AccountRentalsController {
  constructor(private readonly portal: PortalService) {}

  private async detail(items: Promise<object[]>, key: string) {
    return (await items).find((i) => (i as { id: string }).id === key) ?? null;
  }
  private page = async (items: Promise<object[]>) => ({ items: await items, nextCursor: null });

  @Post('tenant/uploads')
  upload(@Body({ schema: file }) body: z.output<typeof file>) {
    return this.portal.upload(body);
  }

  @Get('tenant/:section')
  tenant(@Param('section', { schema: id }) s: string) {
    return this.page(this.portal.tenant(s));
  }

  @Get('tenant/:section/:id')
  tenantOne(@Param('section', { schema: id }) s: string, @Id() key: string) {
    return this.detail(this.portal.tenant(s), key);
  }

  @Post('tenant/:section')
  @Idempotent()
  tenantCreate(@Param('section', { schema: id }) s: string, @Body() body: unknown) {
    return this.portal.tenantCreate(s, body);
  }

  @Post('tenant/:section/:id/:verb')
  @HttpCode(200)
  @Idempotent()
  tenantAct(@Param('section', { schema: id }) s: string, @Id() key: string, @Param('verb', { schema: id }) verb: string, @Body() body: unknown, @Req() request: Request_) {
    return this.portal.tenantAct(s, key, verb, body, request.ip);
  }

  @Get('landlord/:section')
  landlord(@Param('section', { schema: id }) s: string) {
    return this.page(this.portal.landlord(s));
  }

  @Get('landlord/:section/:id')
  landlordOne(@Param('section', { schema: id }) s: string, @Id() key: string) {
    return this.detail(this.portal.landlord(s), key);
  }

  @Post('landlord/:section/:id/:verb')
  @HttpCode(200)
  @Idempotent()
  landlordAct(@Param('section', { schema: id }) s: string, @Id() key: string, @Param('verb', { schema: id }) verb: string, @Body() body: unknown) {
    return this.portal.landlordAct(s, key, verb, body);
  }

  @Get('owner/:section')
  owner(@Param('section', { schema: id }) s: string) {
    return this.page(this.portal.owned(s));
  }

  @Get('owner/:section/:id')
  ownerOne(@Param('section', { schema: id }) s: string, @Id() key: string) {
    return this.detail(this.portal.owned(s), key);
  }

  @Post('owner/:section/:id/:verb')
  @HttpCode(200)
  @Idempotent()
  ownerAct(@Param('section', { schema: id }) s: string, @Id() key: string, @Param('verb', { schema: id }) verb: string, @Body() body: unknown) {
    return this.portal.ownedPay(s, key, verb, body);
  }

  @Post('contractor/uploads')
  contractorUpload(@Body({ schema: file }) body: z.output<typeof file>) {
    return this.portal.contractorUpload(body);
  }

  @Get('contractor/:section')
  contractor(@Param('section', { schema: id }) s: string) {
    return this.page(this.portal.contractor(s));
  }

  @Get('contractor/:section/:id')
  contractorOne(@Param('section', { schema: id }) s: string, @Id() key: string) {
    return this.detail(this.portal.contractor(s), key);
  }

  @Post('contractor/:section/:id/:verb')
  @HttpCode(200)
  @Idempotent()
  contractorAct(@Param('section', { schema: id }) s: string, @Id() key: string, @Param('verb', { schema: id }) verb: string, @Body() body: unknown) {
    return this.portal.contractorAct(s, key, verb, body);
  }
}
