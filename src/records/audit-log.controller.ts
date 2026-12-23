import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AuditLogService } from './audit-log.service.js';
import { auditExportSchema, auditQuery } from './records.schemas.js';

/** Read-only by design: no update or delete routes. */
@Controller('audit-events')
export class AuditLogController {
  constructor(private readonly log: AuditLogService) {}

  @Get()
  @Can('audit-log', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: auditQuery }) query: z.output<typeof auditQuery>) {
    return this.log.list(me, query);
  }

  @Get(':id')
  @Can('audit-log', 'view')
  get(@CurrentUser() me: SessionUser, @Param('id', { schema: z.uuid() }) id: string) {
    return this.log.get(me, id);
  }

  @Post('verify')
  @HttpCode(200)
  @Can('audit-log', 'view')
  verify() {
    return this.log.verify();
  }

  @Post('exports')
  @HttpCode(200)
  @Can('audit-log', 'view')
  export(@CurrentUser() me: SessionUser, @Body({ schema: auditExportSchema }) body: z.output<typeof auditExportSchema>) {
    return this.log.export(me, body);
  }
}
