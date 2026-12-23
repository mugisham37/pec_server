import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Put } from '@nestjs/common';
import { z } from 'zod';
import { ifMatch } from '../identity/users.controller.js';
import type { DepartmentId } from '../domain/common.js';
import type { DocType, SetupStepId } from '../domain/settings.js';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { CompanyService } from './company.service.js';
import { DepartmentsService } from './departments.service.js';
import { NumberFormatsService } from './number-formats.service.js';
import * as s from './org.schemas.js';
import { SetupService } from './setup.service.js';
import { TaxRatesService } from './tax-rates.service.js';

@Controller()
export class OrgController {
  constructor(
    private readonly company: CompanyService,
    private readonly departments: DepartmentsService,
    private readonly formats: NumberFormatsService,
    private readonly taxRates: TaxRatesService,
    private readonly setup: SetupService,
  ) {}

  @Get('company')
  @Can('settings.company', 'view')
  getCompany() {
    return this.company.get();
  }

  @Put('company')
  @Can('settings.company', 'edit')
  saveCompany(@Body({ schema: s.companyProfileSchema }) body: s.CompanyProfileInput, @Headers('if-match') match?: string) {
    return this.company.save(body, ifMatch(match));
  }

  @Post('company/logo/upload')
  @HttpCode(200)
  @Can('settings.company', 'edit')
  logoUpload(@Body({ schema: s.logoUploadSchema }) body: z.output<typeof s.logoUploadSchema>) {
    return this.company.logoUpload(body);
  }

  @Get('integrations/rra/tin/:tin')
  @Can('settings.company', 'view')
  verifyTin(@Param('tin', { schema: s.tinParam }) tin: string) {
    return this.company.verifyTin(tin);
  }

  // Names and codes feed pickers on every screen.
  @Get('departments')
  @SignedIn()
  listDepartments() {
    return this.departments.list();
  }

  @Put('departments/:id')
  @Can('settings.company', 'edit')
  saveDepartment(@Param('id', { schema: s.departmentKey }) id: DepartmentId, @Body({ schema: s.departmentSchema }) body: s.DepartmentInput, @Headers('if-match') match?: string) {
    return this.departments.save(id, body, ifMatch(match));
  }

  @Post('departments/:id/archive')
  @HttpCode(200)
  @Can('settings.company', 'edit')
  archiveDepartment(@Param('id', { schema: s.departmentKey }) id: DepartmentId, @Body({ schema: s.archiveSchema }) body: z.output<typeof s.archiveSchema>) {
    return this.departments.setArchived(id, body.archived);
  }

  @Get('number-formats')
  @Can('settings.company', 'view')
  listFormats() {
    return this.formats.list();
  }

  @Put('number-formats/:id')
  @Can('settings.company', 'edit')
  updateFormat(@Param('id', { schema: s.docTypeParam }) id: DocType, @Body({ schema: s.numberFormatSchema }) body: s.NumberFormatInput, @Headers('if-match') match?: string) {
    return this.formats.update(id, body, ifMatch(match));
  }

  @Get('tax-rates')
  @Can('settings.taxes', 'view')
  listTaxRates() {
    return this.taxRates.list();
  }

  @Post('tax-rates')
  @Can('settings.taxes', 'edit')
  @Idempotent()
  addTaxRate(@Body({ schema: s.taxRateSchema }) body: s.TaxRateInput) {
    return this.taxRates.add(body);
  }

  @Delete('tax-rates/:id')
  @HttpCode(204)
  @Can('settings.taxes', 'edit')
  async cancelTaxRate(@Param('id', { schema: z.uuid() }) id: string) {
    await this.taxRates.cancel(id);
  }

  @Get('setup')
  @Can('settings.company', 'view')
  async getSetup(@CurrentUser() me: SessionUser) {
    return { ...(await this.setup.get(me)), company: await this.company.get() };
  }

  @Put('setup/company')
  @Can('settings.company', 'edit')
  setupCompany(@Body({ schema: s.setupCompanySchema }) body: s.SetupCompanyInput, @Headers('if-match') match?: string) {
    return this.company.save(body, ifMatch(match));
  }

  @Put('setup/steps/:step')
  @Can('settings.company', 'edit')
  setStep(@CurrentUser() me: SessionUser, @Param('step', { schema: s.setupStepParam }) step: SetupStepId, @Body({ schema: s.setupStepSchema }) body: z.output<typeof s.setupStepSchema>) {
    return this.setup.setStep(me, step, body.state);
  }

  @Put('setup/taxes')
  @Can('settings.company', 'edit')
  saveTaxSetup(@Body({ schema: s.taxSetupSchema }) body: s.TaxSetupInput, @Headers('if-match') match?: string) {
    return this.setup.saveTaxes(body, ifMatch(match));
  }

  @Post('setup/approval-preset')
  @HttpCode(200)
  @Can('settings', 'edit')
  approvalPreset(@CurrentUser() me: SessionUser, @Body({ schema: s.presetSchema }) body: z.output<typeof s.presetSchema>) {
    return this.setup.applyPreset(me, body.preset);
  }

  @Post('setup/complete')
  @HttpCode(200)
  @Can('settings.company', 'edit')
  completeSetup(@CurrentUser() me: SessionUser) {
    return this.setup.complete(me);
  }

  @Post('dev/setup/reset')
  @HttpCode(200)
  @Can('settings.company', 'edit')
  resetSetup(@CurrentUser() me: SessionUser) {
    return this.setup.reset(me);
  }
}
