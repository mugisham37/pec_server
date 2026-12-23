import { Body, Controller, Delete, Get, Headers, HttpCode, Param, ParseIntPipe, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import * as s from './operations.schemas.js';
import { ReceiptsService } from './receipts.service.js';
import { RequisitionsService } from './requisitions.service.js';

const ifMatch = (header?: string) => (header ? Number(header.replace(/\D/g, '')) : undefined);

@Controller('requisitions')
export class RequisitionsController {
  constructor(private readonly requisitions: RequisitionsService) {}

  @Get()
  @Can('requisitions', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: s.listQuery }) query: s.ListQuery) {
    return this.requisitions.list(me, query);
  }

  @Get(':ref')
  @SignedIn()
  get(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    return this.requisitions.get(me, ref);
  }

  @Post()
  @Can('requisitions', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.createSchema }) body: z.output<typeof s.createSchema>) {
    return this.requisitions.create(me, body.linked);
  }

  @Patch(':ref')
  @SignedIn()
  save(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.draftPatch }) body: s.DraftPatch, @Headers('if-match') match?: string) {
    return this.requisitions.save(me, ref, body, ifMatch(match));
  }

  @Delete(':ref')
  @HttpCode(204)
  @SignedIn()
  async discard(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    await this.requisitions.discard(me, ref);
  }

  @Post(':ref/submit')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  submit(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    return this.requisitions.submit(me, ref);
  }

  @Post(':ref/cancel')
  @HttpCode(200)
  @SignedIn()
  cancel(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    return this.requisitions.cancel(me, ref);
  }

  @Post(':ref/return')
  @HttpCode(200)
  @SignedIn()
  sendBack(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.returnSchema }) body: z.output<typeof s.returnSchema>) {
    return this.requisitions.sendBack(me, ref, body.message);
  }

  @Post(':ref/pay')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  pay(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.paymentSchema }) body: s.PaymentInput) {
    return this.requisitions.pay(me, ref, body);
  }
}

/** Receipts (requester side) and reconciliation (Finance). */
@Controller('requisitions/:ref')
export class ReceiptsController {
  constructor(private readonly receipts: ReceiptsService) {}

  @Get('receipts')
  @SignedIn()
  view(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    return this.receipts.view(me, ref);
  }

  @Post('receipts/uploads')
  @SignedIn()
  presign(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.uploadSchema }) body: z.output<typeof s.uploadSchema>) {
    return this.receipts.presign(me, ref, body);
  }

  @Post('receipts/scan')
  @HttpCode(200)
  @SignedIn()
  scan(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.scanSchema }) body: z.output<typeof s.scanSchema>) {
    return this.receipts.scan(me, ref, body.uploadKey);
  }

  @Post('receipts')
  @SignedIn()
  @Idempotent()
  save(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.receiptSchema }) body: s.ReceiptInputBody) {
    return this.receipts.save(me, ref, body);
  }

  @Post('receipts/batch')
  @SignedIn()
  @Idempotent()
  batch(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.receiptBatchSchema }) body: s.ReceiptBatch) {
    return this.receipts.addBatch(me, ref, body);
  }

  @Delete('receipts/:id')
  @HttpCode(204)
  @SignedIn()
  async remove(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Param('id', { schema: s.uuid }) id: string) {
    await this.receipts.remove(me, ref, id);
  }

  @Post('receipts/submit')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  send(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    return this.receipts.send(me, ref);
  }

  @Post('cash-return-declaration')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  declare(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.declarationSchema }) body: z.output<typeof s.declarationSchema>) {
    return this.receipts.declareCashReturn(me, ref, body);
  }

  @Post('receipt-reminders')
  @HttpCode(200)
  @SignedIn()
  remind(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.reminderSchema }) body: z.output<typeof s.reminderSchema>) {
    return this.receipts.remind(me, ref, body.message);
  }

  @Put('reconcile/actuals/:line')
  @Can('transactions', 'edit')
  actual(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Param('line', ParseIntPipe) line: number, @Body({ schema: s.actualSchema }) body: z.output<typeof s.actualSchema>, @Headers('if-match') match?: string) {
    return this.receipts.setActual(me, ref, line, body.amount, ifMatch(match));
  }

  @Post('receipts/:id/accept')
  @HttpCode(200)
  @Can('transactions', 'edit')
  accept(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Param('id', { schema: s.uuid }) id: string, @Body({ schema: s.acceptSchema }) body: z.output<typeof s.acceptSchema>) {
    return this.receipts.accept(me, ref, id, body.reason);
  }

  @Post('receipts/request-new')
  @HttpCode(200)
  @Can('transactions', 'edit')
  requestNew(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.requestNewSchema }) body: z.output<typeof s.requestNewSchema>) {
    return this.receipts.requestNew(me, ref, body.receiptIds, body.message);
  }

  @Post('receipts/reject')
  @HttpCode(200)
  @Can('transactions', 'edit')
  reject(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.rejectSchema }) body: z.output<typeof s.rejectSchema>) {
    return this.receipts.reject(me, ref, body.reason);
  }

  @Post('cash-returns')
  @Can('transactions', 'edit')
  @Idempotent()
  cashReturn(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.cashReturnSchema }) body: s.CashReturn) {
    return this.receipts.cashReturn(me, ref, body);
  }

  @Post('reconcile/top-up')
  @Can('transactions', 'edit')
  @Idempotent()
  topUp(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.topUpSchema }) body: s.TopUp) {
    return this.receipts.topUp(me, ref, body);
  }

  @Post('reconcile/complete')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  complete(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    return this.receipts.complete(me, ref);
  }
}
