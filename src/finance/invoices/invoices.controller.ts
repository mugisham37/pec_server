import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ifMatch } from '../../identity/users.controller.js';
import { Can, CurrentUser } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { invoicePatch, invoiceQuery, invoiceSchema, issueSchema, paymentSchema, reasonSchema, ref } from '../finance.schemas.js';
import { InvoicesService } from './invoices.service.js';

@Controller('invoices')
export class InvoicesController {
  constructor(private readonly service: InvoicesService) {}

  @Get()
  @Can('invoices', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: invoiceQuery }) query: z.output<typeof invoiceQuery>) {
    return this.service.list(me, query);
  }

  @Get(':ref')
  @Can('invoices', 'view')
  get(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string) {
    return this.service.get(me, r);
  }

  @Post()
  @Can('invoices', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: invoiceSchema }) body: z.output<typeof invoiceSchema>) {
    return this.service.create(me, body);
  }

  @Patch(':ref')
  @Can('invoices', 'edit')
  save(
    @CurrentUser() me: SessionUser,
    @Param('ref', { schema: ref }) r: string,
    @Body({ schema: invoicePatch }) body: z.output<typeof invoicePatch>,
    @Headers('if-match') match?: string,
  ) {
    return this.service.saveDraft(me, r, body, ifMatch(match));
  }

  @Delete(':ref')
  @HttpCode(204)
  @Can('invoices', 'edit')
  async discard(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string) {
    await this.service.discard(me, r);
  }

  @Post(':ref/issue')
  @HttpCode(200)
  @Can('transactions', 'create')
  @Idempotent()
  issue(@Param('ref', { schema: ref }) r: string, @Body({ schema: issueSchema }) body: z.output<typeof issueSchema>) {
    return this.service.issue(r, body.sentVia);
  }

  @Post(':ref/void')
  @HttpCode(200)
  @Can('transactions', 'create')
  void(@Param('ref', { schema: ref }) r: string, @Body({ schema: reasonSchema }) body: z.output<typeof reasonSchema>) {
    return this.service.void(r, body.reason);
  }

  @Post(':ref/payments')
  @HttpCode(200)
  @Can('invoices', 'edit')
  @Idempotent()
  pay(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string, @Body({ schema: paymentSchema }) body: z.output<typeof paymentSchema>) {
    return this.service.recordPayment(me, r, body);
  }
}
