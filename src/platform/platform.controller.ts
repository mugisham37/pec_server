import { Body, Controller, Delete, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { uuid } from '../identity/identity.schemas.js';
import { CurrentUser, PlatformOnly } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { companiesQuery, companyStatusSchema, createCompanySchema, impersonateSchema, platformStatusSchema, platformUserSchema, platformUsersQuery, reasonSchema } from './platform.schemas.js';
import { PlatformService } from './platform.service.js';

@PlatformOnly()
@Controller('platform')
export class PlatformController {
  constructor(private readonly platform: PlatformService) {}

  @Get('companies')
  companies(@Query({ schema: companiesQuery }) query: z.output<typeof companiesQuery>) {
    return this.platform.listCompanies(query);
  }

  @Get('companies/:id')
  company(@Param('id', { schema: uuid }) id: string) {
    return this.platform.getCompany(id);
  }

  @Get('companies/:id/admins')
  admins(@Param('id', { schema: uuid }) id: string) {
    return this.platform.admins(id);
  }

  @Post('companies')
  @PlatformOnly('platform-owner')
  create(@CurrentUser() me: SessionUser, @Body({ schema: createCompanySchema }) body: z.output<typeof createCompanySchema>) {
    return this.platform.createCompany(me, body);
  }

  @Post('companies/:id/status')
  @HttpCode(200)
  @PlatformOnly('platform-owner')
  status(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: companyStatusSchema }) body: z.output<typeof companyStatusSchema>) {
    return this.platform.setCompanyStatus(me, id, body.status, body.reason);
  }

  @Post('companies/:id/users/:userId/reset-2fa')
  @HttpCode(204)
  async resetTwoStep(
    @CurrentUser() me: SessionUser,
    @Param('id', { schema: uuid }) id: string,
    @Param('userId', { schema: uuid }) userId: string,
    @Body({ schema: reasonSchema }) body: z.output<typeof reasonSchema>,
  ) {
    await this.platform.resetTwoStep(me, id, userId, body.reason);
  }

  @Get('users')
  @PlatformOnly('platform-owner')
  users(@Query({ schema: platformUsersQuery }) query: z.output<typeof platformUsersQuery>) {
    return this.platform.listPlatformUsers(query);
  }

  @Post('users')
  @PlatformOnly('platform-owner')
  invite(@CurrentUser() me: SessionUser, @Body({ schema: platformUserSchema }) body: z.output<typeof platformUserSchema>) {
    return this.platform.invitePlatformUser(me, body);
  }

  @Post('users/:id/status')
  @HttpCode(204)
  @PlatformOnly('platform-owner')
  async userStatus(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: platformStatusSchema }) body: z.output<typeof platformStatusSchema>) {
    await this.platform.setPlatformUserStatus(me, id, body.status);
  }

  @Post('impersonation')
  @PlatformOnly('platform-owner')
  impersonate(@CurrentUser() me: SessionUser, @Body({ schema: impersonateSchema }) body: z.output<typeof impersonateSchema>) {
    return this.platform.impersonate(me, body);
  }

  @Delete('impersonation')
  @HttpCode(204)
  @PlatformOnly('platform-owner')
  async end(@CurrentUser() me: SessionUser) {
    await this.platform.endImpersonation(me);
  }
}
