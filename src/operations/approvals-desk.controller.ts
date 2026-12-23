import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import type { ApprovalSubject } from '../domain/operations.js';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { pageQuerySchema, type PageQuery } from '../shared/pagination.js';
import type { z } from 'zod';
import { ApprovalsDeskService } from './approvals-desk.service.js';
import * as s from './operations.schemas.js';

/** Alongside the engine's `GET /approvals` and `POST /approvals/:id/{approve,reject,request-changes}`. */
@Controller('approvals')
export class ApprovalsDeskController {
  constructor(private readonly desk: ApprovalsDeskService) {}

  @Get('inbox')
  @SignedIn()
  inbox(@CurrentUser() me: SessionUser, @Query({ schema: s.inboxQuery }) query: s.InboxQuery) {
    return this.desk.inbox(me, query);
  }

  @Get('context')
  @SignedIn()
  context(@CurrentUser() me: SessionUser, @Query({ schema: s.contextQuery }) query: s.ContextQuery) {
    return this.desk.context(me, query);
  }

  @Get('mine')
  @SignedIn()
  mine(@CurrentUser() me: SessionUser, @Query({ schema: pageQuerySchema }) query: PageQuery) {
    return this.desk.mine(me, query);
  }

  @Get('decision-queue')
  @Can('approvals', 'view')
  queue(@CurrentUser() me: SessionUser) {
    return this.desk.decisionQueue(me);
  }

  // Who may decide is enforced by the engine (role, limit, delegation, separation of duties).
  @Post('batch')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  batch(@Body({ schema: s.batchSchema }) body: z.output<typeof s.batchSchema>) {
    return this.desk.batch(body.ids);
  }

  @Post(':id/quick-approve')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  quickApprove(@Param('id', { schema: s.uuid }) id: string) {
    return this.desk.quickApprove(id);
  }

  @Post(':id/undo')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  undo(@Param('id', { schema: s.uuid }) id: string) {
    return this.desk.undo(id);
  }
}

@Controller('approval-flows/:subject')
export class ApprovalFlowsController {
  constructor(private readonly desk: ApprovalsDeskService) {}

  @Get()
  @Can('settings', 'view')
  get(@Param('subject', { schema: s.subject }) subject: ApprovalSubject) {
    return this.desk.flow(subject);
  }

  @Post('versions')
  @Can('settings', 'edit')
  @Idempotent()
  publish(@CurrentUser() me: SessionUser, @Param('subject', { schema: s.subject }) subject: ApprovalSubject, @Body({ schema: s.publishSchema }) body: s.PublishInput) {
    return this.desk.publish(me, subject, body);
  }
}
