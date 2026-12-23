import { ifMatch } from '../../identity/users.controller.js';
import { Body, Controller, Get, HttpCode, Param, Post, Put, Query, Headers } from '@nestjs/common';
import type { z } from 'zod';
import { DepartmentId } from '../../domain/common.js';
import { Can, CurrentUser } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import { budgetChangeSchema, budgetSchema, fyQuery } from '../finance.schemas.js';
import { BudgetsService } from './budgets.service.js';

@Controller('budgets')
export class BudgetsController {
  constructor(private readonly service: BudgetsService) {}

  @Get()
  @Can('budgets', 'view')
  overview(@CurrentUser() me: SessionUser, @Query({ schema: fyQuery }) q: z.output<typeof fyQuery>) {
    return this.service.overview(me, q.fy);
  }

  @Post('changes')
  @HttpCode(200)
  @Can('budgets', 'view')
  @Idempotent()
  change(@CurrentUser() me: SessionUser, @Body({ schema: budgetChangeSchema }) body: z.output<typeof budgetChangeSchema>) {
    return this.service.change(me, body);
  }

  @Put(':fy/:departmentId')
  @Can('budgets', 'edit')
  save(
    @CurrentUser() me: SessionUser,
    @Param('fy', { schema: fyQuery.shape.fy }) fy: number,
    @Param('departmentId', { schema: DepartmentId }) departmentId: z.output<typeof DepartmentId>,
    @Body({ schema: budgetSchema }) body: z.output<typeof budgetSchema>,
    @Headers('if-match') match?: string,
  ) {
    return this.service.save(me, fy, departmentId, body, ifMatch(match));
  }
}
