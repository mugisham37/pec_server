import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { CommsAdminService } from './comms-admin.service.js';
import * as s from './comms.schemas.js';
import { CommsService } from './comms.service.js';

const id = z.uuid();

@Controller('comms')
export class CommsController {
  constructor(
    private readonly admin: CommsAdminService,
    private readonly comms: CommsService,
    private readonly audit: AuditService,
  ) {}

  @Get('templates')
  @Can('settings', 'view')
  templates() {
    return this.admin.templates();
  }

  @Post('templates')
  @Can('settings', 'edit')
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.templateSchema }) body: z.output<typeof s.templateSchema>) {
    return this.admin.create(me, body);
  }

  @Post('templates/preview')
  @HttpCode(200)
  @Can('settings', 'view')
  preview(@Body({ schema: s.previewSchema }) body: z.output<typeof s.previewSchema>) {
    return this.admin.preview(body);
  }

  @Post('templates/test')
  @HttpCode(200)
  @Can('settings', 'edit')
  @Throttle({ default: { ttl: 60_000, limit: 5 } })
  test(@Body({ schema: s.testSchema }) body: z.output<typeof s.testSchema>) {
    return this.admin.test(body);
  }

  @Patch('templates/:id')
  @Can('settings', 'edit')
  update(@Param('id', { schema: id }) templateId: string, @Body({ schema: s.templatePatchSchema }) body: z.output<typeof s.templatePatchSchema>, @Headers('if-match') match?: string) {
    return this.admin.update(templateId, body, Number(match?.replaceAll('"', '')) || undefined);
  }

  @Delete('templates/:id')
  @HttpCode(204)
  @Can('settings', 'edit')
  remove(@Param('id', { schema: id }) templateId: string) {
    return this.admin.remove(templateId);
  }

  @Get('messages')
  @SignedIn()
  messages(@CurrentUser() me: SessionUser, @Query({ schema: s.messagesQuery }) query: z.output<typeof s.messagesQuery>) {
    return this.admin.messages(me, query);
  }

  @Post('messages/:id/resend')
  @SignedIn()
  @Idempotent()
  resend(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) messageId: string) {
    return this.admin.resend(me, messageId);
  }

  @Put('preferences')
  @Can('settings', 'edit')
  async preference(@Body({ schema: s.preferenceSchema }) { channel, optOut, ...subject }: z.output<typeof s.preferenceSchema>) {
    await this.comms.setPreference(subject, channel, optOut);
    await this.audit.record({ action: 'update', entity: 'comm-preference', entityId: (subject.partyId ?? subject.userId)!, module: 'admin', summary: `${optOut ? 'Opted out of' : 'Opted into'} ${channel}` });
    return { channel, optOut };
  }
}
