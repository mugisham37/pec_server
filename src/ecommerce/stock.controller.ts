import { Body, Controller, Get, Param, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import * as s from './stock.schemas.js';
import { StockService } from './stock.service.js';

const Ref = () => Param('ref', { schema: s.refParam });

@Controller('stock')
export class StockController {
  constructor(private readonly stock: StockService) {}

  @Get('levels')
  @Can('ecommerce', 'view')
  levels(@CurrentUser() me: SessionUser, @Query({ schema: s.levelsQuery }) q: z.output<typeof s.levelsQuery>) {
    return this.stock.levels(me, q);
  }

  @Get('reorder-suggestions')
  @Can('ecommerce', 'view')
  reorder() {
    return this.stock.reorder();
  }

  @Put('reorder-points')
  @Can('ecommerce', 'edit')
  setReorder(@CurrentUser() me: SessionUser, @Body({ schema: s.reorderBody }) body: z.output<typeof s.reorderBody>) {
    return this.stock.setReorder(me, body);
  }

  @Get('transfers')
  @Can('ecommerce', 'view')
  transfers(@Query({ schema: s.pageQuery }) q: z.output<typeof s.pageQuery>) {
    return this.stock.transfers(q);
  }

  @Post('transfers')
  @Can('ecommerce', 'edit')
  @Idempotent()
  request(@CurrentUser() me: SessionUser, @Body({ schema: s.transferBody }) body: z.output<typeof s.transferBody>) {
    return this.stock.requestTransfer(me, body);
  }

  @Post('transfers/:ref/dispatch')
  @Can('ecommerce', 'edit')
  @Idempotent()
  dispatch(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.stock.dispatch(me, ref);
  }

  @Post('transfers/:ref/receive')
  @Can('ecommerce', 'edit')
  @Idempotent()
  receive(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.receiveTransferBody }) body: z.output<typeof s.receiveTransferBody>) {
    return this.stock.receive(me, ref, body);
  }

  @Post('transfers/:ref/cancel')
  @Can('ecommerce', 'edit')
  cancelTransfer(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.stock.cancelTransfer(me, ref);
  }

  @Get('counts')
  @Can('ecommerce', 'view')
  counts(@Query({ schema: s.pageQuery }) q: z.output<typeof s.pageQuery>) {
    return this.stock.counts(q);
  }

  @Get('counts/:ref')
  @Can('ecommerce', 'view')
  count(@Ref() ref: string) {
    return this.stock.getCount(ref);
  }

  @Post('counts')
  @Can('ecommerce', 'edit')
  @Idempotent()
  plan(@CurrentUser() me: SessionUser, @Body({ schema: s.countBody }) body: z.output<typeof s.countBody>) {
    return this.stock.planCount(me, body);
  }

  @Post('counts/:ref/start')
  @Can('ecommerce', 'edit')
  start(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.stock.startCount(me, ref);
  }

  @Put('counts/:ref/lines')
  @Can('ecommerce', 'edit')
  enter(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.countedBody }) body: z.output<typeof s.countedBody>) {
    return this.stock.enterCount(me, ref, body);
  }

  @Post('counts/:ref/submit')
  @Can('ecommerce', 'edit')
  submit(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.stock.submitCount(me, ref);
  }

  @Post('counts/:ref/approve')
  // The service decides: a store manager within the variance limit, otherwise an approver.
  @Can('ecommerce', 'edit')
  @Idempotent()
  approve(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.stock.approveCount(me, ref);
  }

  @Post('counts/:ref/cancel')
  @Can('ecommerce', 'edit')
  cancelCount(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.stock.cancelCount(me, ref);
  }

  @Get('batches')
  @Can('ecommerce', 'view')
  batches(@Query({ schema: s.expiryQuery }) q: z.output<typeof s.expiryQuery>) {
    return this.stock.expiring(q);
  }

  @Get('serials')
  @Can('ecommerce', 'view')
  serials(@Query({ schema: s.serialQuery }) q: z.output<typeof s.serialQuery>) {
    return this.stock.serialList(q);
  }
}
