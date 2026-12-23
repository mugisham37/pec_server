import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ifMatch } from '../../identity/users.controller.js';
import { Can, CurrentUser } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { approveManySchema, approveSchema, billPatch, billQuery, billSchema, reasonSchema, ref, scheduleSchema } from '../finance.schemas.js';
import { BillsService } from './bills.service.js';

@Controller('bills')
export class BillsController {
  constructor(private readonly service: BillsService) {}

  @Get()
  @Can('invoices', 'view')
  list(@Query({ schema: billQuery }) query: z.output<typeof billQuery>) {
    return this.service.list(query);
  }

  @Get(':ref')
  @Can('invoices', 'view')
  get(@Param('ref', { schema: ref }) r: string) {
    return this.service.get(r);
  }

  @Post()
  @Can('invoices', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: billSchema }) body: z.output<typeof billSchema>) {
    return this.service.create(me, body);
  }

  @Patch(':ref')
  @Can('invoices', 'edit')
  save(
    @CurrentUser() me: SessionUser,
    @Param('ref', { schema: ref }) r: string,
    @Body({ schema: billPatch }) body: z.output<typeof billPatch>,
    @Headers('if-match') match?: string,
  ) {
    return this.service.save(me, r, body, ifMatch(match));
  }

  @Post('approve')
  @HttpCode(200)
  @Can('invoices', 'edit')
  @Idempotent()
  approveMany(@CurrentUser() me: SessionUser, @Body({ schema: approveManySchema }) body: z.output<typeof approveManySchema>) {
    return this.service.approveMany(me, body.ids);
  }

  @Post(':ref/approve')
  @HttpCode(200)
  @Can('invoices', 'edit')
  @Idempotent()
  approve(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string, @Body({ schema: approveSchema }) body: z.output<typeof approveSchema>) {
    return this.service.approve(me, { ref: r }, body.payFrom);
  }

  @Post(':ref/reject')
  @HttpCode(200)
  @Can('invoices', 'edit')
  reject(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string, @Body({ schema: reasonSchema }) body: z.output<typeof reasonSchema>) {
    return this.service.reject(me, r, body.reason);
  }

  @Post(':ref/restore')
  @HttpCode(200)
  @Can('invoices', 'edit')
  restore(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string) {
    return this.service.restore(me, r);
  }

  @Post(':ref/schedule')
  @HttpCode(200)
  @Can('invoices', 'edit')
  schedule(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string, @Body({ schema: scheduleSchema }) body: z.output<typeof scheduleSchema>) {
    return this.service.schedule(me, r, body);
  }

  @Delete(':ref/schedule')
  @Can('invoices', 'edit')
  unschedule(@CurrentUser() me: SessionUser, @Param('ref', { schema: ref }) r: string) {
    return this.service.schedule(me, r, null);
  }
}
