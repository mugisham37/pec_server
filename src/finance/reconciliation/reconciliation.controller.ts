import { ifMatch } from '../../identity/users.controller.js';
import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Post, Put } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { countSchema, entrySchema, period, reasonSchema, ref, startCloseSchema, statementSchema, taskSchema, txIdSchema, uuid } from '../finance.schemas.js';
import { MonthCloseService } from './month-close.service.js';
import { ReconciliationService } from './reconciliation.service.js';

@Controller()
export class ReconciliationController {
  constructor(
    private readonly service: ReconciliationService,
    private readonly close: MonthCloseService,
  ) {}

  @Get('reconciliations')
  @Can('reconciliation', 'view')
  list() {
    return this.service.list();
  }

  @Get('accounts/:slug/reconciliations/:period')
  @Can('reconciliation', 'view')
  workspace(@Param('slug', { schema: ref }) slug: string, @Param('period', { schema: period }) p: string) {
    return this.service.workspace(slug, p);
  }

  @Post('statement-lines/:id/match')
  @HttpCode(200)
  @Can('reconciliation', 'edit')
  match(@Param('id', { schema: uuid }) id: string, @Body({ schema: txIdSchema }) body: z.output<typeof txIdSchema>) {
    return this.service.match(id, body.txId);
  }

  @Delete('statement-lines/:id/match')
  @Can('reconciliation', 'edit')
  unmatch(@Param('id', { schema: uuid }) id: string) {
    return this.service.unmatch(id);
  }

  @Post('statement-lines/:id/entry')
  @Can('reconciliation', 'edit')
  @Idempotent()
  createEntry(@Param('id', { schema: uuid }) id: string, @Body({ schema: entrySchema }) body: z.output<typeof entrySchema>) {
    return this.service.createEntry(id, body);
  }

  @Delete('statement-lines/:id/entry')
  @Can('reconciliation', 'edit')
  undoEntry(@Param('id', { schema: uuid }) id: string) {
    return this.service.undoEntry(id);
  }

  @Post('accounts/:id/statements')
  @Can('reconciliation', 'edit')
  @Idempotent()
  importStatement(@Param('id', { schema: uuid }) id: string, @Body({ schema: statementSchema }) body: z.output<typeof statementSchema>) {
    return this.service.importStatement(id, body);
  }

  @Post('accounts/:id/reconciliations/:period/finish')
  @HttpCode(200)
  @Can('reconciliation', 'edit')
  finish(@Param('id', { schema: uuid }) id: string, @Param('period', { schema: period }) p: string) {
    return this.service.finish(id, p);
  }

  @Get('month-closes/:period')
  @Can('reconciliation', 'view')
  getClose(@Param('period', { schema: period }) p: string) {
    return this.close.get(p);
  }

  @Post('month-closes')
  @Can('reconciliation', 'edit')
  @Idempotent()
  start(@Body({ schema: startCloseSchema }) body: z.output<typeof startCloseSchema>) {
    return this.close.start(body.period);
  }

  @Put('month-closes/:period/tasks/:taskId')
  @Can('reconciliation', 'edit')
  setTask(@Param('period', { schema: period }) p: string, @Param('taskId', { schema: ref }) taskId: string, @Body({ schema: taskSchema }) body: z.output<typeof taskSchema>, @Headers('if-match') match?: string) {
    return this.close.setTask(p, taskId, body.done, ifMatch(match));
  }

  @Post('month-closes/:period/petty-cash-count')
  @HttpCode(200)
  @Can('reconciliation', 'edit')
  @Idempotent()
  count(@Param('period', { schema: period }) p: string, @Body({ schema: countSchema }) body: z.output<typeof countSchema>) {
    return this.close.countPettyCash(p, body.counted);
  }

  // "view" at the door: the CEO locks without reconciliation:edit; the service checks the role.
  @Post('month-closes/:period/lock')
  @HttpCode(200)
  @Can('reconciliation', 'view')
  lock(@CurrentUser() me: SessionUser, @Param('period', { schema: period }) p: string) {
    return this.close.lock(me, p);
  }

  @Post('month-closes/:period/reopen')
  @HttpCode(200)
  @Can('reconciliation', 'view')
  reopen(@CurrentUser() me: SessionUser, @Param('period', { schema: period }) p: string, @Body({ schema: reasonSchema }) body: z.output<typeof reasonSchema>) {
    return this.close.reopen(me, p, body.reason);
  }
}
