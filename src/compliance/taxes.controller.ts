import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import {
  accountSchema, approvalNoteSchema, yearParam, propertyTaxSchema, calendarSchema, ebmRequestSchema, fileReturnSchema, monthParam, payeFileSchema, payReturnSchema,
  payrollLinesSchema, payrollPaySchema, runDecisionSchema, runNoteSchema, refParam, returnsQuery, rssbSchema, uuidParam, vatPeriodParam,
} from './compliance.schemas.js';
import { PayrollService } from './payroll.service.js';
import { TaxExtraService } from './tax-extra.service.js';
import { TaxesService } from './taxes.service.js';

@Controller()
export class TaxesController {
  constructor(
    private readonly taxes: TaxesService,
    private readonly payroll: PayrollService,
    private readonly extra: TaxExtraService,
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

  @Get('taxes/wht-certificates')
  @Can('taxes', 'view')
  certificates() {
    return this.extra.certificates();
  }

  @Get('taxes/cit/:year')
  @Can('taxes', 'view')
  cit(@Param('year', { schema: yearParam }) year: number) {
    return this.extra.cit(year);
  }

  @Post('taxes/cit/:year/provision')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  provide(@Param('year', { schema: yearParam }) year: number) {
    return this.extra.provide(year);
  }

  @Get('taxes/property/:year')
  @Can('taxes', 'view')
  property(@Param('year', { schema: yearParam }) year: number) {
    return this.extra.propertyRegister(year);
  }

  @Put('taxes/property')
  @Can('taxes', 'edit')
  saveProperty(@Body({ schema: propertyTaxSchema }) body: z.output<typeof propertyTaxSchema>) {
    return this.extra.saveProperty(body);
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

  @Get('payroll/:period/run')
  @Can('taxes', 'view')
  run(@Param('period', { schema: monthParam }) period: string) {
    return this.payroll.run(period);
  }

  @Post('payroll/:period/from-staff')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  fromStaff(@Param('period', { schema: monthParam }) period: string) {
    return this.payroll.fromStaff(period);
  }

  @Post('payroll/:period/submit')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  submit(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string, @Body({ schema: runNoteSchema }) body: z.output<typeof runNoteSchema>) {
    return this.payroll.submit(me, period, body.note);
  }

  @Post('payroll/:period/decide')
  @HttpCode(200)
  @Idempotent()
  @Can('transactions', 'approve')
  decide(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string, @Body({ schema: runDecisionSchema }) body: z.output<typeof runDecisionSchema>) {
    return this.payroll.decide(me, period, body.approve, body.note);
  }

  @Post('payroll/:period/post')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  post(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string) {
    return this.payroll.post(me, period);
  }

  @Post('payroll/:period/pay')
  @HttpCode(200)
  @Idempotent()
  @Can('transactions', 'create')
  paySalaries(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string, @Body({ schema: payrollPaySchema }) body: z.output<typeof payrollPaySchema>) {
    return this.payroll.paySalaries(me, period, body);
  }

  @Get('payroll/:period/payslips/:lineId')
  @Can('taxes', 'view')
  payslip(@Param('period', { schema: monthParam }) period: string, @Param('lineId', { schema: uuidParam }) lineId: string) {
    return this.payroll.payslip(period, lineId);
  }

  @Get('payroll/:period/payslips/:lineId/pdf')
  @Can('taxes', 'view')
  payslipPdf(@Param('period', { schema: monthParam }) period: string, @Param('lineId', { schema: uuidParam }) lineId: string) {
    return this.payroll.payslipPdf(period, lineId);
  }

  @Post('payroll/:period/payslips/send')
  @HttpCode(200)
  @Idempotent()
  @Can('taxes', 'edit')
  sendPayslips(@Param('period', { schema: monthParam }) period: string) {
    return this.payroll.sendPayslips(period);
  }

  /* Own payslips */

  @Get('payroll/mine')
  @SignedIn()
  mine(@CurrentUser() me: SessionUser) {
    return this.payroll.mySlips(me.userId);
  }

  @Get('payroll/mine/:period/:lineId')
  @SignedIn()
  mySlip(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string, @Param('lineId', { schema: uuidParam }) lineId: string) {
    return this.payroll.payslip(period, lineId, me.userId);
  }

  @Get('payroll/mine/:period/:lineId/pdf')
  @SignedIn()
  mySlipPdf(@CurrentUser() me: SessionUser, @Param('period', { schema: monthParam }) period: string, @Param('lineId', { schema: uuidParam }) lineId: string) {
    return this.payroll.payslipPdf(period, lineId, me.userId);
  }

  @Put('payroll/employees/:userId/rssb')
  @HttpCode(204)
  @Can('taxes', 'edit')
  async rssb(@Param('userId', { schema: uuidParam }) userId: string, @Body({ schema: rssbSchema }) body: z.output<typeof rssbSchema>) {
    await this.payroll.setRssb(userId, body.rssbNumber);
  }
}
