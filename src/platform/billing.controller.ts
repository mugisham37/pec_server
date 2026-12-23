import { Body, Controller, Get, HttpCode, Param, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import { uuid } from '../identity/identity.schemas.js';
import { CurrentUser, PlatformOnly } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { CompanyBillingService } from './billing.service.js';
import { billingPlanSchema, billingRequestSchema, billingSettingsSchema } from './platform.schemas.js';

@PlatformOnly()
@Controller('api/platform/v1/billing')
export class BillingController {
  constructor(private readonly billing: CompanyBillingService) {}

  @Get('settings')
  settings() {
    return this.billing.settings();
  }

  @Put('settings')
  @PlatformOnly('platform-owner')
  save(@CurrentUser() me: SessionUser, @Body({ schema: billingSettingsSchema }) body: z.output<typeof billingSettingsSchema>) {
    return this.billing.saveSettings(me, body);
  }

  @Get('plans')
  plans() {
    return this.billing.plans();
  }

  @Put('plans')
  @HttpCode(204)
  @PlatformOnly('platform-owner')
  async plan(@CurrentUser() me: SessionUser, @Body({ schema: billingPlanSchema }) body: z.output<typeof billingPlanSchema>) {
    await this.billing.savePlan(me, body);
  }

  @Get('invoices')
  invoices() {
    return this.billing.invoices();
  }

  @Post('run')
  @HttpCode(204)
  @PlatformOnly('platform-owner')
  async run() {
    await this.billing.run();
  }

  @Post('invoices/:id/request-payment')
  @HttpCode(200)
  @Idempotent()
  @PlatformOnly('platform-owner')
  request(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: billingRequestSchema }) body: z.output<typeof billingRequestSchema>) {
    return this.billing.request(me, id, body);
  }

  @Post('invoices/:id/void')
  @HttpCode(204)
  @PlatformOnly('platform-owner')
  async void(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string) {
    await this.billing.void(me, id);
  }
}
