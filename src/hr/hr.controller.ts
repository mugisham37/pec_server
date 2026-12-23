import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import * as s from './hr.schemas.js';
import { HrService } from './hr.service.js';

const id = z.uuid();

@Controller('hr')
export class HrController {
  constructor(private readonly hr: HrService) {}

  @Get('staff')
  @Can('users', 'view')
  list(@CurrentUser() me: SessionUser) {
    return this.hr.list(me);
  }

  /** Own record, or anyone's for those who may view users. */
  @Get('staff/:id')
  @SignedIn()
  get(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) staffId: string) {
    return this.hr.get(me, staffId);
  }

  @Post('staff')
  @Can('users', 'edit')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.staffBody }) body: z.output<typeof s.staffBody>) {
    return this.hr.create(me, body);
  }

  @Patch('staff/:id')
  @Can('users', 'edit')
  update(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) staffId: string, @Body({ schema: s.staffPatch }) body: z.output<typeof s.staffPatch>) {
    return this.hr.update(me, staffId, body);
  }

  @Post('staff/:id/documents')
  @Can('users', 'edit')
  @Idempotent()
  document(@Param('id', { schema: id }) staffId: string, @Body({ schema: s.documentBody }) body: z.output<typeof s.documentBody>) {
    return this.hr.addDocument(staffId, body);
  }

  @Get('leave-types')
  @SignedIn()
  types() {
    return this.hr.types();
  }

  @Post('leave-types')
  @HttpCode(200)
  @Can('users', 'edit')
  saveType(@CurrentUser() me: SessionUser, @Body({ schema: s.leaveTypeBody }) body: z.output<typeof s.leaveTypeBody>) {
    return this.hr.saveType(me, body);
  }

  @Get('me')
  @SignedIn()
  mine(@CurrentUser() me: SessionUser) {
    return this.hr.mine(me.userId);
  }

  @Get('leave')
  @SignedIn()
  requests(@CurrentUser() me: SessionUser, @Query({ schema: s.leaveQuery }) q: z.output<typeof s.leaveQuery>) {
    return this.hr.requests(me, q);
  }

  @Post('leave')
  @SignedIn()
  @Idempotent()
  request(@CurrentUser() me: SessionUser, @Body({ schema: s.leaveBody }) body: z.output<typeof s.leaveBody>) {
    return this.hr.requestLeave(me, body);
  }

  @Post('leave/:id/decide')
  @HttpCode(200)
  @SignedIn()
  decide(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) leaveId: string, @Body({ schema: s.leaveDecision }) body: z.output<typeof s.leaveDecision>) {
    return this.hr.decide(me, leaveId, body.approve, body.note);
  }

  @Post('leave/:id/cancel')
  @HttpCode(200)
  @SignedIn()
  cancel(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) leaveId: string) {
    return this.hr.cancel(me, leaveId);
  }

  @Post('attendance/clock')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  clock(@CurrentUser() me: SessionUser, @Body({ schema: z.object({ source: z.enum(['console', 'field']).default('console') }) }) body: { source: 'console' | 'field' }) {
    return this.hr.clockSelf(me, body.source);
  }

  @Get('attendance')
  @Can('users', 'view')
  day(@CurrentUser() me: SessionUser, @Query({ schema: s.attendanceQuery }) q: z.output<typeof s.attendanceQuery>) {
    return this.hr.day(me, q.day);
  }

  @Post('attendance')
  @HttpCode(200)
  @Can('users', 'view')
  record(@CurrentUser() me: SessionUser, @Body({ schema: s.attendanceBody }) body: z.output<typeof s.attendanceBody>) {
    return this.hr.record(me, body);
  }
}
