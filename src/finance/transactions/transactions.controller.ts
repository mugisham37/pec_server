import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ifMatch } from '../../identity/users.controller.js';
import { Can, CurrentUser } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { categorySchema, categoryUndoSchema, counterSchema, matchSchema, ref, splitSchema, txQuery } from '../finance.schemas.js';
import { TransactionsService } from './transactions.service.js';

@Controller('transactions')
export class TransactionsController {
  constructor(private readonly service: TransactionsService) {}

  @Get()
  @Can('transactions', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: txQuery }) query: z.output<typeof txQuery>) {
    return this.service.list(me, query);
  }

  @Get(':ref')
  @Can('transactions', 'view')
  get(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string) {
    return this.service.get(me, r);
  }

  @Post(':ref/match')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  match(@Param('ref', { schema: ref }) r: string, @Body({ schema: matchSchema }) body: z.output<typeof matchSchema>) {
    return this.service.match(r, body.invoiceId);
  }

  @Post(':ref/match/undo')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  undoMatch(@Param('ref', { schema: ref }) r: string) {
    return this.service.undoMatch(r);
  }

  @Patch(':ref/category')
  @Can('transactions', 'edit')
  categorise(@Param('ref', { schema: ref }) r: string, @Body({ schema: categorySchema }) body: z.output<typeof categorySchema>, @Headers('if-match') match?: string) {
    return this.service.categorise(r, body, ifMatch(match));
  }

  @Post(':ref/category/undo')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  undoCategorise(@Param('ref', { schema: ref }) r: string, @Body({ schema: categoryUndoSchema }) body: z.output<typeof categoryUndoSchema>) {
    return this.service.undoCategorise(r, body);
  }

  @Post(':ref/transfer')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  transfer(@Param('ref', { schema: ref }) r: string, @Body({ schema: counterSchema }) body: z.output<typeof counterSchema>) {
    return this.service.markAsTransfer(r, body.counterAccountId);
  }

  @Post(':ref/transfer/undo')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  undoTransfer(@Param('ref', { schema: ref }) r: string) {
    return this.service.undoTransferMark(r);
  }

  @Post(':ref/exclude')
  @HttpCode(200)
  @Can('transactions', 'edit')
  exclude(@Param('ref', { schema: ref }) r: string) {
    return this.service.exclude(r);
  }

  @Post(':ref/restore')
  @HttpCode(200)
  @Can('transactions', 'edit')
  restore(@Param('ref', { schema: ref }) r: string) {
    return this.service.restore(r);
  }

  @Post(':ref/split')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  split(@Param('ref', { schema: ref }) r: string, @Body({ schema: splitSchema }) body: z.output<typeof splitSchema>) {
    return this.service.split(r, body);
  }

  @Post(':ref/split/undo')
  @HttpCode(200)
  @Can('transactions', 'edit')
  @Idempotent()
  undoSplit(@Param('ref', { schema: ref }) r: string) {
    return this.service.undoSplit(r);
  }
}
