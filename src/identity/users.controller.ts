import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { inviteSchema, pageQuery, statusSchema, updateUserSchema, usersQuery, uuid, type PageQueryIn } from './identity.schemas.js';
import { UsersService } from './users.service.js';

/** `If-Match: 3` or `"3"`; absent means no precondition. */
export const ifMatch = (header?: string) => (header ? Number(header.replace(/\D/g, '')) : undefined);

@Controller('users')
export class UsersController {
  constructor(private readonly users: UsersService) {}

  @Get()
  @Can('users', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: usersQuery }) query: z.output<typeof usersQuery>) {
    return this.users.list(me, query);
  }

  @Get(':id')
  @Can('users', 'view')
  get(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string) {
    return this.users.get(me, id);
  }

  @Get(':id/login-events')
  @Can('users', 'edit')
  loginEvents(@Param('id', { schema: uuid }) id: string, @Query({ schema: pageQuery }) query: PageQueryIn) {
    return this.users.loginEvents(id, query);
  }

  @Post('invites')
  @Can('users', 'edit')
  invite(@CurrentUser() me: SessionUser, @Body({ schema: inviteSchema }) body: z.output<typeof inviteSchema>) {
    return this.users.invite(me, body);
  }

  @Patch(':id')
  @Can('users', 'edit')
  update(
    @CurrentUser() me: SessionUser,
    @Param('id', { schema: uuid }) id: string,
    @Body({ schema: updateUserSchema }) body: z.output<typeof updateUserSchema>,
    @Headers('if-match') match?: string,
  ) {
    return this.users.update(me, id, body, ifMatch(match));
  }

  @Post(':id/status')
  @HttpCode(200)
  @Can('users', 'edit')
  setStatus(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: statusSchema }) body: z.output<typeof statusSchema>) {
    return this.users.setStatus(me, id, body.status);
  }

  @Post(':id/invite/resend')
  @HttpCode(200)
  @Can('users', 'edit')
  resend(@Param('id', { schema: uuid }) id: string) {
    return this.users.resendInvite(id);
  }

  @Delete(':id/invite')
  @HttpCode(204)
  @Can('users', 'edit')
  async revoke(@Param('id', { schema: uuid }) id: string) {
    await this.users.revokeInvite(id);
  }

  @Post(':id/invite/restore')
  @HttpCode(200)
  @Can('users', 'edit')
  restore(@Param('id', { schema: uuid }) id: string) {
    return this.users.restoreInvite(id);
  }
}
