import { Body, Controller, Get, HttpCode, Param, Post } from '@nestjs/common';
import type { z } from 'zod';
import type { Module } from '../domain/permissions.js';
import { CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AccessService } from './access.service.js';
import { accessRequestSchema, moduleParam } from './identity.schemas.js';

@SignedIn()
@Controller('access/:module')
export class AccessController {
  constructor(private readonly access: AccessService) {}

  @Get('owner')
  owner(@Param('module', { schema: moduleParam }) module: Module) {
    return this.access.owner(module);
  }

  @Get('requests/latest')
  latest(@CurrentUser() me: SessionUser, @Param('module', { schema: moduleParam }) module: Module) {
    return this.access.latest(me, module);
  }

  @Post('requests')
  @HttpCode(204)
  async request(@CurrentUser() me: SessionUser, @Param('module', { schema: moduleParam }) module: Module, @Body({ schema: accessRequestSchema }) body: z.output<typeof accessRequestSchema>) {
    await this.access.request(me, module, body.message);
  }
}
