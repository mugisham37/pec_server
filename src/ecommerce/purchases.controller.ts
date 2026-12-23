import { Body, Controller, Get, Param, Post, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import * as s from './ecommerce.schemas.js';
import { PurchasesService } from './purchases.service.js';

const Ref = () => Param('ref', { schema: s.refParam });

@Controller('purchase-orders')
export class PurchasesController {
  constructor(private readonly purchases: PurchasesService) {}

  @Get()
  @Can('ecommerce', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: s.purchasesQuery }) q: z.output<typeof s.purchasesQuery>) {
    return this.purchases.list(me, q);
  }

  @Get(':ref')
  @Can('ecommerce', 'view')
  get(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.purchases.get(me, ref);
  }

  @Post()
  @Can('ecommerce', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.createPoBody }) body: z.output<typeof s.createPoBody>) {
    return this.purchases.create(me, body);
  }

  @Post(':ref/submit')
  @Can('ecommerce', 'create')
  @Idempotent()
  submit(@CurrentUser() me: SessionUser, @Ref() ref: string) {
    return this.purchases.submit(me, ref);
  }

  @Post(':ref/cancel')
  @Can('ecommerce', 'edit')
  cancel(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.reasonBody }) body: z.output<typeof s.reasonBody>) {
    return this.purchases.cancel(me, ref, body.reason);
  }

  @Post(':ref/receipts')
  @Can('ecommerce', 'edit')
  @Idempotent()
  receive(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.receivePoBody }) body: z.output<typeof s.receivePoBody>) {
    return this.purchases.receive(me, ref, body);
  }

  @Post(':ref/problems')
  @Can('ecommerce', 'edit')
  problem(@CurrentUser() me: SessionUser, @Ref() ref: string, @Body({ schema: s.problemBody }) body: z.output<typeof s.problemBody>) {
    return this.purchases.reportProblem(me, ref, body.message);
  }
}
