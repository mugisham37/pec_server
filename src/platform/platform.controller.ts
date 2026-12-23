import { Body, Controller, Delete, Get, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { uuid } from '../identity/identity.schemas.js';
import { CurrentUser, PlatformOnly } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AnnouncementsService } from './announcements.service.js';
import { announcementSchema, companiesQuery, companyStatusSchema, createCompanySchema, impersonateSchema, modulesSchema, platformAuditQuery, platformRoleSchema, platformStatusSchema, platformUserSchema, platformUsersQuery, reasonSchema } from './platform.schemas.js';
import { PlatformService } from './platform.service.js';
import { SystemHealthService } from './system-health.service.js';

/** `/api/platform/v1`; `/api/v1/platform` is the old path, kept for one release. */
@PlatformOnly()
@Controller(['api/platform/v1', 'platform'])
export class PlatformController {
  constructor(
    private readonly platform: PlatformService,
    private readonly announcements: AnnouncementsService,
    private readonly health: SystemHealthService,
  ) {}

  @Get('companies/:id/users')
  companyUsers(@Param('id', { schema: uuid }) id: string, @Query({ schema: platformUsersQuery }) query: z.output<typeof platformUsersQuery>) {
    return this.platform.companyUsers(id, query);
  }

  @Put('companies/:id/modules')
  @PlatformOnly('platform-owner')
  modules(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: modulesSchema }) body: z.output<typeof modulesSchema>) {
    return this.platform.setModules(me, id, body);
  }

  @Post('users/:id/role')
  @HttpCode(204)
  @PlatformOnly('platform-owner')
  async userRole(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: platformRoleSchema }) body: z.output<typeof platformRoleSchema>) {
    await this.platform.setPlatformUserRole(me, id, body.role);
  }

  @Get('audit')
  audit(@Query({ schema: platformAuditQuery }) query: z.output<typeof platformAuditQuery>) {
    return this.platform.listAudit(query);
  }

  @Post('audit/verify')
  @HttpCode(200)
  verifyAudit() {
    return this.platform.verifyAudit();
  }

  @Get('health')
  system() {
    return this.health.system();
  }

  @Get('health/queues')
  queues() {
    return this.health.queueStats();
  }

  @Get('announcements')
  list() {
    return this.announcements.list();
  }

  @Post('announcements')
  @PlatformOnly('platform-owner')
  announce(@CurrentUser() me: SessionUser, @Body({ schema: announcementSchema }) body: z.output<typeof announcementSchema>) {
    return this.announcements.create(me.impersonating?.platformUserId ?? me.userId, body);
  }

  @Delete('announcements/:id')
  @HttpCode(204)
  @PlatformOnly('platform-owner')
  async removeAnnouncement(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string) {
    await this.announcements.remove(me.impersonating?.platformUserId ?? me.userId, id);
  }

  @Get('impersonation')
  current(@CurrentUser() me: SessionUser) {
    return this.platform.currentImpersonation(me);
  }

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
  impersonate(@CurrentUser() me: SessionUser, @Body({ schema: impersonateSchema }) body: z.output<typeof impersonateSchema>) {
    return this.platform.impersonate(me, body);
  }

  @Delete('impersonation')
  @HttpCode(204)
  async end(@CurrentUser() me: SessionUser) {
    await this.platform.endImpersonation(me);
  }
}
