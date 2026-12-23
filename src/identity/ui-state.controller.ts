import { Body, Controller, Delete, Get, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { draftSchema, pageQuery, reportExportSchema, scheduleActiveSchema, scheduleSchema, slug, uuid, type PageQueryIn } from './identity.schemas.js';
import { UiStateService } from './ui-state.service.js';

@Controller()
export class UiStateController {
  constructor(private readonly state: UiStateService) {}

  @Get('me/drafts/:kind')
  @SignedIn()
  list(@CurrentUser() me: SessionUser, @Param('kind', { schema: slug }) kind: string, @Query({ schema: pageQuery }) query: PageQueryIn) {
    return this.state.listDrafts(me, kind, query);
  }

  @Get('me/drafts/:kind/:id')
  @SignedIn()
  get(@CurrentUser() me: SessionUser, @Param('kind', { schema: slug }) kind: string, @Param('id', { schema: slug }) id: string) {
    return this.state.getDraft(me, kind, id);
  }

  @Put('me/drafts/:kind/:id')
  @SignedIn()
  save(@CurrentUser() me: SessionUser, @Param('kind', { schema: slug }) kind: string, @Param('id', { schema: slug }) id: string, @Body({ schema: draftSchema }) body: z.output<typeof draftSchema>) {
    return this.state.saveDraft(me, kind, id, body.value);
  }

  @Delete('me/drafts/:kind/:id')
  @HttpCode(204)
  @SignedIn()
  async discard(@CurrentUser() me: SessionUser, @Param('kind', { schema: slug }) kind: string, @Param('id', { schema: slug }) id: string) {
    await this.state.discardDraft(me, kind, id);
  }

  @Get('me/reports-state')
  @SignedIn()
  reports(@CurrentUser() me: SessionUser) {
    return this.state.reportsState(me);
  }

  @Put('me/reports/:slug/favourite')
  @SignedIn()
  favourite(@CurrentUser() me: SessionUser, @Param('slug', { schema: slug }) report: string) {
    return this.state.toggleFavourite(me, report);
  }

  @Post('me/reports/:slug/opened')
  @HttpCode(204)
  @SignedIn()
  async opened(@CurrentUser() me: SessionUser, @Param('slug', { schema: slug }) report: string) {
    await this.state.markOpened(me, report);
  }

  @Post('me/reports/:slug/exports')
  @HttpCode(204)
  @Can('reports', 'export')
  async exported(@Param('slug', { schema: slug }) report: string, @Body({ schema: reportExportSchema }) body: z.output<typeof reportExportSchema>) {
    await this.state.recordExport(report, body);
  }

  @Post('report-schedules')
  @Can('reports', 'export')
  schedule(@CurrentUser() me: SessionUser, @Body({ schema: scheduleSchema }) body: z.output<typeof scheduleSchema>) {
    return this.state.saveSchedule(me, body);
  }

  @Patch('report-schedules/:id')
  @Can('reports', 'export')
  setActive(@CurrentUser() me: SessionUser, @Param('id', { schema: uuid }) id: string, @Body({ schema: scheduleActiveSchema }) body: z.output<typeof scheduleActiveSchema>) {
    return this.state.setScheduleActive(me, id, body.active);
  }
}
