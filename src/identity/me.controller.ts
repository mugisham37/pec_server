import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query, Req, Res } from '@nestjs/common';
import type { z } from 'zod';
import { CurrentUser, SessionId, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AuthService, type Http } from './auth.service.js';
import {
  backupCodesSchema,
  changePasswordSchema,
  codeSchema,
  delegatesQuery,
  displaySchema,
  inboxQuery,
  readSchema,
  unreadSchema,
  notificationPrefsSchema,
  outOfOfficeSchema,
  pageQuery,
  updateMeSchema,
  uuid,
  type PageQueryIn,
} from './identity.schemas.js';
import { MeService } from './me.service.js';
import { UsersService } from './users.service.js';
import { ifMatch } from './users.controller.js';

const enrolment = { beforeMfa: true, platform: true };

@Controller('me')
export class MeController {
  constructor(
    private readonly me: MeService,
    private readonly users: UsersService,
    private readonly auth: AuthService,
  ) {}

  @Get()
  @SignedIn(enrolment)
  get(@CurrentUser() me: SessionUser, @SessionId() session: string, @Req() req: Http['req'], @Res({ passthrough: true }) res: unknown) {
    this.auth.setCsrf({ req, res }, session);
    return this.me.get(me);
  }

  @Patch()
  @SignedIn()
  update(@CurrentUser() me: SessionUser, @Body({ schema: updateMeSchema }) body: z.output<typeof updateMeSchema>, @Headers('if-match') match?: string) {
    return this.me.update(me, body, ifMatch(match));
  }

  @Post('password')
  @HttpCode(200)
  @SignedIn()
  password(@CurrentUser() me: SessionUser, @SessionId() session: string, @Body({ schema: changePasswordSchema }) body: z.output<typeof changePasswordSchema>) {
    return this.me.changePassword(me, session, body);
  }

  @Get('security')
  @SignedIn(enrolment)
  security(@CurrentUser() me: SessionUser) {
    return this.me.security(me);
  }

  @Post('2fa/setup')
  @HttpCode(200)
  @SignedIn(enrolment)
  setup(@CurrentUser() me: SessionUser) {
    return this.me.setupTwoStep(me);
  }

  @Post('2fa/enable')
  @HttpCode(200)
  @SignedIn(enrolment)
  enable(@CurrentUser() me: SessionUser, @Body({ schema: codeSchema }) body: z.output<typeof codeSchema>) {
    return this.me.enableTwoStep(me, body.code);
  }

  @Post('2fa/backup-codes')
  @HttpCode(200)
  @SignedIn({ platform: true })
  backupCodes(@CurrentUser() me: SessionUser, @Body({ schema: backupCodesSchema }) body: z.output<typeof backupCodesSchema>) {
    return this.me.backupCodes(me, body.otp, body.regenerate);
  }

  @Get('sessions')
  @SignedIn()
  sessions(@CurrentUser() me: SessionUser, @SessionId() session: string) {
    return this.me.listSessions(me, session);
  }

  @Delete('sessions/:id')
  @HttpCode(204)
  @SignedIn()
  async revoke(@CurrentUser() me: SessionUser, @SessionId() session: string, @Param('id', { schema: uuid }) id: string) {
    await this.me.revokeSession(me, session, id);
  }

  @Post('sessions/revoke-others')
  @HttpCode(200)
  @SignedIn()
  revokeOthers(@CurrentUser() me: SessionUser, @SessionId() session: string) {
    return this.me.revokeOthers(me, session);
  }

  @Post('sessions/:id/untrust')
  @HttpCode(204)
  @SignedIn()
  async untrust(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string) {
    await this.me.untrust(me, id);
  }

  @Get('login-events')
  @SignedIn()
  loginEvents(@CurrentUser() me: SessionUser, @Query({ schema: pageQuery }) query: PageQueryIn) {
    return this.users.loginEvents(me.userId, query);
  }

  @Get('preferences')
  @SignedIn()
  preferences(@CurrentUser() me: SessionUser) {
    return this.me.preferences(me);
  }

  @Put('preferences/display')
  @SignedIn()
  display(@CurrentUser() me: SessionUser, @Body({ schema: displaySchema }) body: z.output<typeof displaySchema>) {
    return this.me.saveDisplay(me, body);
  }

  @Put('preferences/notifications')
  @SignedIn()
  notifications(@CurrentUser() me: SessionUser, @Body({ schema: notificationPrefsSchema }) body: z.output<typeof notificationPrefsSchema>) {
    return this.me.saveNotifications(me, body);
  }

  @Get('delegates')
  @SignedIn()
  delegates(@CurrentUser() me: SessionUser, @Query({ schema: delegatesQuery }) query: z.output<typeof delegatesQuery>) {
    return this.me.delegates(me, query.on);
  }

  @Put('out-of-office')
  @SignedIn()
  setOutOfOffice(@CurrentUser() me: SessionUser, @Body({ schema: outOfOfficeSchema }) body: z.output<typeof outOfOfficeSchema>) {
    return this.me.saveOutOfOffice(me, body);
  }

  @Delete('out-of-office')
  @SignedIn()
  clearOutOfOffice(@CurrentUser() me: SessionUser) {
    return this.me.saveOutOfOffice(me, null);
  }

  @Get('notifications')
  @SignedIn()
  inbox(@CurrentUser() me: SessionUser, @Query({ schema: inboxQuery }) query: z.output<typeof inboxQuery>) {
    return this.me.inbox(me, query);
  }

  @Post('notifications/read')
  @HttpCode(200)
  @SignedIn()
  read(@CurrentUser() me: SessionUser, @Body({ schema: readSchema }) body: z.output<typeof readSchema>) {
    return this.me.markRead(me, true, body.ids);
  }

  @Post('notifications/unread')
  @HttpCode(200)
  @SignedIn()
  unread(@CurrentUser() me: SessionUser, @Body({ schema: unreadSchema }) body: z.output<typeof unreadSchema>) {
    return this.me.markRead(me, false, body.ids);
  }

  @Get('activity')
  @SignedIn()
  activity(@CurrentUser() me: SessionUser, @Query({ schema: pageQuery }) query: PageQueryIn) {
    return this.me.activity(me, query);
  }
}
