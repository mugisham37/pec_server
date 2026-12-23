import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { DataRequestsService } from '../parties/data-requests.service.js';
import { AccountRoute } from '../shared/auth/decorators.js';
import { AccountCoreService } from './account-core.service.js';
import * as s from './account.schemas.js';

const id = z.uuid();

/** S98-S102 and data-protection requests. Every query is scoped to the signed-in party. */
@Controller('api/account/v1')
export class AccountCoreController {
  constructor(
    private readonly account: AccountCoreService,
    private readonly requests: DataRequestsService,
  ) {}

  @Get('urgent')
  @AccountRoute()
  urgent() {
    return this.account.urgent();
  }

  @Get('profile')
  @AccountRoute()
  profile() {
    return this.account.profile();
  }

  @Post('profile')
  @HttpCode(200)
  @AccountRoute()
  updateProfile(@Body({ schema: s.profileBody }) body: z.output<typeof s.profileBody>) {
    return this.account.updateProfile(body);
  }

  @Get('messages')
  @AccountRoute()
  messages(@Query({ schema: s.pageQuery }) query: z.output<typeof s.pageQuery>) {
    return this.account.messages(query);
  }

  @Get('messages/:id')
  @AccountRoute()
  message(@Param('id', { schema: id }) messageId: string) {
    return this.account.message(messageId);
  }

  @Get('data-requests')
  @AccountRoute()
  dataRequests() {
    return this.requests.listForParty();
  }

  @Get('data-requests/:id')
  @AccountRoute()
  dataRequest(@Param('id', { schema: id }) requestId: string) {
    return this.requests.getForParty(requestId);
  }

  @Get('data-requests/:id/download')
  @AccountRoute()
  download(@Param('id', { schema: id }) requestId: string) {
    return this.requests.downloadForParty(requestId);
  }

  @Post('data-requests')
  @AccountRoute()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  raise(@Body({ schema: s.dataRequestBody }) body: z.output<typeof s.dataRequestBody>) {
    return this.requests.raiseForParty(body);
  }
}
