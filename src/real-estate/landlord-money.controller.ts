import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { ifMatch } from '../identity/users.controller.js';
import { z } from 'zod';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { LandlordMoneyService } from './landlord-money.service.js';
import * as s from './real-estate.schemas.js';

const summariesQuery = s.listQuery.extend({ period: s.period.optional() });

@Controller()
export class LandlordMoneyController {
  constructor(private readonly service: LandlordMoneyService) {}

  @Get('landlords/summaries')
  @Can('real-estate', 'view')
  summaries(@Query({ schema: summariesQuery }) query: z.output<typeof summariesQuery>) {
    return this.service.summaries(query, query.period);
  }

  @Get('landlords/:slug/statements/:period')
  @Can('real-estate', 'view')
  statement(@CurrentUser() me: SessionUser, @Param('slug', { schema: s.slug }) slug: string, @Param('period', { schema: s.period }) period: string) {
    return this.service.statement(me, slug, period);
  }

  /** real-estate:create or transactions:create: checked in the service. */
  @Post('landlords/:slug/payouts')
  @SignedIn()
  @Idempotent()
  requestPayout(@CurrentUser() me: SessionUser, @Param('slug', { schema: s.slug }) slug: string, @Body({ schema: s.payoutSchema }) body: s.In<typeof s.payoutSchema>) {
    return this.service.requestPayout(me, slug, body);
  }

  @Post('payouts/:ref/pay')
  @HttpCode(200)
  @Can('transactions', 'create')
  @Idempotent()
  pay(@Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.accountSchema }) body: s.In<typeof s.accountSchema>) {
    return this.service.payPayout(ref, body.accountId);
  }

  @Get('commissions')
  @Can('real-estate', 'view')
  commissions(@Query({ schema: s.commissionsQuery }) query: s.In<typeof s.commissionsQuery>) {
    return this.service.commissions(query);
  }

  @Post('commissions/:ref/receive')
  @HttpCode(200)
  @Can('transactions', 'create')
  @Idempotent()
  receive(@Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.receiveSchema }) body: s.In<typeof s.receiveSchema>) {
    return this.service.receive(ref, body);
  }

  @Post('commissions/:ref/adjustments')
  @Can('real-estate', 'edit')
  @Idempotent()
  adjust(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.adjustmentSchema }) body: s.In<typeof s.adjustmentSchema>) {
    return this.service.adjust(me, ref, body);
  }

  @Get('commission-rules')
  @Can('real-estate', 'view')
  rules(@Query({ schema: s.listQuery }) query: s.In<typeof s.listQuery>) {
    return this.service.rules(query);
  }

  /** Finance manager or CEO only: checked in the service. */
  @Put('commission-rules/landlords/:id')
  @SignedIn()
  landlordRate(@CurrentUser() me: SessionUser, @Param('id', { schema: s.uuid }) id: string, @Body({ schema: s.landlordRateSchema }) body: s.In<typeof s.landlordRateSchema>, @Headers('if-match') match?: string) {
    return this.service.setLandlordRate(me, id, body.bps, ifMatch(match));
  }

  @Put('commission-rules/properties/:id')
  @SignedIn()
  propertyRate(@CurrentUser() me: SessionUser, @Param('id', { schema: s.uuid }) id: string, @Body({ schema: s.propertyRateSchema }) body: s.In<typeof s.propertyRateSchema>, @Headers('if-match') match?: string) {
    return this.service.setPropertyRate(me, id, body.bps, ifMatch(match));
  }
}
