import { Body, Controller, Get, Headers, HttpCode, Param, Post, Query } from '@nestjs/common';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { DealsService } from './deals.service.js';
import * as s from './real-estate.schemas.js';

@Controller('deals')
export class DealsController {
  constructor(private readonly service: DealsService) {}

  @Get()
  @Can('real-estate', 'view')
  list(@Query({ schema: s.dealsQuery }) query: s.In<typeof s.dealsQuery>) {
    return this.service.list(query);
  }

  @Get(':ref')
  @Can('real-estate', 'view')
  get(@Param('ref', { schema: s.ref }) ref: string) {
    return this.service.get(ref);
  }

  @Post()
  @Can('real-estate', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.listingSchema }) body: s.In<typeof s.listingSchema>) {
    return this.service.create(me, body);
  }

  @Post(':ref/stage')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  @Idempotent()
  stage(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.stageSchema }) body: s.In<typeof s.stageSchema>, @Headers('if-match') match?: string) {
    return this.service.moveStage(me, ref, body, ifMatch(match));
  }

  @Post(':ref/payments')
  @Can('real-estate', 'edit')
  @Idempotent()
  payment(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.buyerPaymentSchema }) body: s.In<typeof s.buyerPaymentSchema>) {
    return this.service.buyerPayment(me, ref, body);
  }
}
