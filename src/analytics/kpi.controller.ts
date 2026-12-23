import { Controller, Get, Query } from '@nestjs/common';
import type { z } from 'zod';
import { CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { kpiQuery } from './kpi.rules.js';
import { KpiService } from './kpi.service.js';

@Controller('kpis')
export class KpiController {
  constructor(private readonly kpis: KpiService) {}

  /** Checked in the service against the business asked for. */
  @Get()
  @SignedIn()
  list(@CurrentUser() me: SessionUser, @Query({ schema: kpiQuery }) query: z.output<typeof kpiQuery>) {
    return this.kpis.list(me, query);
  }
}
