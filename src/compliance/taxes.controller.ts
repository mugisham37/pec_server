import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import {
  accountSchema, approvalNoteSchema, calendarSchema, ebmRequestSchema, fileReturnSchema, monthParam, payeFileSchema, payReturnSchema,
  payrollLinesSchema, refParam, returnsQuery, rssbSchema, uuidParam, vatPeriodParam,
} from './compliance.schemas.js';
import { PayrollService } from './payroll.service.js';
import { TaxesService } from './taxes.service.js';

@Controller()
export class TaxesController {
  constructor(
    private readonly taxes: TaxesService,
    private readonly payroll: PayrollService,
  ) {}

  @Get('tax-returns')
  @Can('taxes', 'view')
  list(@Query({ schema: returnsQuery }) query: z.output<typeof returnsQuery>) {
    return this.taxes.list(query);
  }

  @Get('taxes/hub')
  @Can('taxes', 'view')
  hub() {
    return this.taxes.hub();
  }

  @Post('taxes/calendar')
  @HttpCode(200)
  @Can('taxes', 'edit')
  calendar(@Body({ schema: calendarSchema }) body: z.output<typeof calendarSchema>) {
    return this.taxes.generateCalendar(body.year);
  }

  @Get('taxes/vat/:period')
  @Can('taxes', 'view')
  vat(@Param('period', { schema: vatPeriodParam }) period: string) {
    return this.taxes.vatReturn(period);
  }

  @Get('taxes/wht/:period')
  @Can('taxes', 'view')
  wht(@Param('period', { schema: monthParam }) period: string) {
    return this.taxes.whtReturn(period);
  }

  @Post('tax-returns/:ref/ready')
  @HttpCode(200)
  @Can('taxes', 'edit')
  ready(@Param('ref', { schema: refParam }) ref: string) {
    return this.taxes.markVatReady(ref);
  }

  @Post('tax-returns/:ref/file')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  file(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string, @Body({ schema: fileReturnSchema }) body: z.output<typeof fileReturnSchema>) {
    return this.taxes.file(me, ref, body);
  }

  @Post('tax-returns/:ref/pay')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  pay(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string, @Body({ schema: payReturnSchema }) body: z.output<typeof payReturnSchema>) {
    return this.taxes.pay(me, ref, body);
  }

  @Post('taxes/ebm-requests')
  @Idempotent()
  @Can('taxes', 'edit')
  ebmRequests(@Body({ schema: ebmRequestSchema }) body: z.output<typeof ebmRequestSchema>) {
    return this.taxes.askSuppliersForEbm(body);
  }

  @Post('bills/:ref/wht-certificate')
  @Idempotent()
  @Can('taxes', 'edit')
  certificate(@Param('ref', { schema: refParam }) ref: string) {
    return this.taxes.issueWhtCertificate(ref);
  }

  /* PAYE & RSSB */

  @Get('taxes/paye/:period')
  @Can('taxes', 'view')
  paye(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string) {
    return this.payroll.view(me, period);
  }

  @Post('taxes/paye/:period/approval')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  approval(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string, @Body({ schema: approvalNoteSchema }) body: z.output<typeof approvalNoteSchema>) {
    return this.payroll.sendForApproval(me, period, body.note);
  }

  @Post('taxes/paye/:period/file')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  filePaye(@Param('period', { schema: monthParam }) period: string, @Body({ schema: payeFileSchema }) body: z.output<typeof payeFileSchema>) {
    return this.payroll.file(period, body);
  }

  @Post('taxes/paye/:period/pay')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  payPaye(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string, @Body({ schema: accountSchema }) body: z.output<typeof accountSchema>) {
    return this.payroll.pay(me, period, body.accountId);
  }

  @Get('payroll/:period/lines')
  @Can('taxes', 'view')
  lines(@Param('period', { schema: monthParam }) period: string) {
    return this.payroll.lines(period);
  }

  @Post('payroll/:period/lines')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  saveLines(@Param('period', { schema: monthParam }) period: string, @Body({ schema: payrollLinesSchema }) body: z.output<typeof payrollLinesSchema>) {
    return this.payroll.saveLines(period, body);
  }

  @Delete('payroll/lines/:id')
  @HttpCode(204)
  @Can('taxes', 'edit')
  async removeLine(@Param('id', { schema: uuidParam }) id: string) {
    await this.payroll.removeLine(id);
  }

  @Post('payroll/:period/post')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  post(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string, @Body({ schema: accountSchema }) body: z.output<typeof accountSchema>) {
    return this.payroll.post(me, period, body.accountId);
  }

  @Put('payroll/employees/:userId/rssb')
  @HttpCode(204)
  @Can('taxes', 'edit')
  async rssb(@Param('userId', { schema: uuidParam }) userId: string, @Body({ schema: rssbSchema }) body: z.output<typeof rssbSchema>) {
    await this.payroll.setRssb(userId, body.rssbNumber);
  }
}
