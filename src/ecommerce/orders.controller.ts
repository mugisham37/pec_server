import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import * as s from './ecommerce.schemas.js';
import { OrdersService } from './orders.service.js';
import { ReturnsService } from './returns.service.js';

const Ref = () => Param('ref', { schema: s.refParam });

@Controller()
export class OrdersController {
  constructor(
    private readonly orders: OrdersService,
    private readonly returns: ReturnsService,
  ) {}

  @Get('orders')
  @Can('ecommerce', 'view')
  list(@Query({ schema: s.ordersQuery }) q: z.output<typeof s.ordersQuery>) {
    return this.orders.list(q);
  }

  @Get('orders/sellable')
  @Can('ecommerce', 'view')
  sellable(@CurrentUser() me: SessionUser) {
    return this.orders.sellable(me);
  }

  @Get('orders/:ref')
  @Can('ecommerce', 'view')
  get(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.orders.get(me, ref);
  }

  @Get('orders/:ref/draft')
  @Can('ecommerce', 'view')
  draft(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.orders.getDraft(me, ref);
  }

  @Get('orders/:ref/returnable')
  @Can('ecommerce', 'view')
  returnable(@Ref() ref: string) {
    return this.orders.returnable(ref);
  }

  @Post('orders')
  @Can('ecommerce', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser) {
    return this.orders.createDraft(me);
  }

  @Patch('orders/:ref/draft')
  @Can('ecommerce', 'create')
  saveDraft(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.draftBody }) body: z.output<typeof s.draftBody>, @Headers('if-match') match?: string) {
    return this.orders.saveDraft(me, ref, body, ifMatch(match));
  }

  @Delete('orders/:ref')
  @Can('ecommerce', 'create')
  @HttpCode(204)
  async discard(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    await this.orders.discardDraft(me, ref);
  }

  @Post('orders/:ref/place')
  @Can('ecommerce', 'create')
  @Idempotent()
  place(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.placeBody }) body: z.output<typeof s.placeBody>) {
    return this.orders.place(me, ref, body);
  }

  @Post('orders/:ref/status')
  @Can('ecommerce', 'edit')
  @Idempotent()
  status(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.statusBody }) body: z.output<typeof s.statusBody>, @Headers('if-match') match?: string) {
    return this.orders.setStatus(me, ref, body.status, ifMatch(match));
  }

  @Post('orders/:ref/undo')
  @Can('ecommerce', 'edit')
  undo(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.orders.undo(me, ref);
  }

  @Post('orders/:ref/payments')
  @Can('ecommerce', 'edit')
  @Idempotent()
  pay(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.paymentBody }) body: z.output<typeof s.paymentBody>) {
    return this.orders.collectPayment(me, ref, body);
  }

  @Post('orders/:ref/rider')
  @Can('ecommerce', 'edit')
  rider(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.riderBody }) body: z.output<typeof s.riderBody>, @Headers('if-match') match?: string) {
    return this.orders.assignRider(me, ref, body, ifMatch(match));
  }

  @Post('orders/:ref/delay')
  @Can('ecommerce', 'edit')
  delay(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.delayBody }) body: z.output<typeof s.delayBody>, @Headers('if-match') match?: string) {
    return this.orders.reportDelay(me, ref, body.minutes, body.note, ifMatch(match));
  }

  @Put('orders/:ref/note')
  @Can('ecommerce', 'edit')
  note(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.noteBody }) body: z.output<typeof s.noteBody>, @Headers('if-match') match?: string) {
    return this.orders.setNote(me, ref, body.note, ifMatch(match));
  }

  @Post('orders/:ref/cancel')
  @Can('ecommerce', 'edit')
  @Idempotent()
  cancel(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.reasonBody }) body: z.output<typeof s.reasonBody>) {
    return this.orders.cancel(me, ref, body.reason);
  }

  @Post('orders/:ref/payment-link')
  @Can('ecommerce', 'edit')
  @Idempotent()
  paymentLink(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.phoneBody }) body: z.output<typeof s.phoneBody>) {
    return this.orders.sendPaymentLink(me, ref, body.phone);
  }

  @Get('returns')
  @Can('ecommerce', 'view')
  listReturns(@Query({ schema: s.returnsQuery }) q: z.output<typeof s.returnsQuery>) {
    return this.returns.list(q);
  }

  @Get('returns/:ref')
  @Can('ecommerce', 'view')
  getReturn(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.returns.get(me, ref);
  }

  @Post('returns')
  @Can('ecommerce', 'create')
  @Idempotent()
  createReturn(@CurrentUser() me: SessionUser, @Body({ schema: s.createReturnBody }) body: z.output<typeof s.createReturnBody>) {
    return this.returns.create(me, body);
  }

  @Post('returns/:ref/approve')
  @Can('ecommerce', 'edit')
  approve(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.returns.approve(me, ref);
  }

  @Post('returns/:ref/receive')
  @Can('ecommerce', 'edit')
  @Idempotent()
  receive(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.receiveReturnBody }) body: z.output<typeof s.receiveReturnBody>) {
    return this.returns.receive(me, ref, body.receivedBy);
  }

  @Post('returns/:ref/complete')
  @Can('ecommerce', 'edit')
  @Idempotent()
  complete(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.inspectBody }) body: z.output<typeof s.inspectBody>) {
    return this.returns.complete(me, ref, body);
  }

  @Post('returns/:ref/reject')
  @Can('ecommerce', 'edit')
  reject(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.reasonBody }) body: z.output<typeof s.reasonBody>) {
    return this.returns.reject(me, ref, body.reason);
  }
}
