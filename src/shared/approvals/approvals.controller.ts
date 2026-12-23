import { Body, Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { Idempotent } from '../idempotency/index.js';
import { pageQuerySchema, type PageQuery } from '../pagination.js';
import { ApprovalsService } from './approvals.service.js';
import { SignedIn } from '../auth/decorators.js';

const idSchema = z.uuid();
const decisionSchema = z.object({ comment: z.string().max(2000).optional() });
type DecisionBody = z.infer<typeof decisionSchema>;

/** Who may decide is enforced by the engine (role, limit, delegation, separation of duties). */
@SignedIn()
@Controller('approvals')
export class ApprovalsController {
  constructor(private readonly approvals: ApprovalsService) {}

  @Get()
  inbox(@Query({ schema: pageQuerySchema }) query: PageQuery) {
    return this.approvals.inbox(query);
  }

  @Post(':id/approve')
  @HttpCode(200)
  @Idempotent()
  approve(@Param('id', { schema: idSchema }) id: string, @Body({ schema: decisionSchema }) body: DecisionBody) {
    return this.approvals.decide(id, 'approved', body.comment);
  }

  @Post(':id/reject')
  @HttpCode(200)
  @Idempotent()
  reject(@Param('id', { schema: idSchema }) id: string, @Body({ schema: decisionSchema }) body: DecisionBody) {
    return this.approvals.decide(id, 'rejected', body.comment);
  }

  @Post(':id/request-changes')
  @HttpCode(200)
  @Idempotent()
  requestChanges(@Param('id', { schema: idSchema }) id: string, @Body({ schema: decisionSchema }) body: DecisionBody) {
    return this.approvals.decide(id, 'changes-requested', body.comment);
  }
}
