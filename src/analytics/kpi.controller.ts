import { Controller, Get, Query } from '@nestjs/common';
import type { z } from 'zod';
import { CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { kpiQuery } from './kpi.rules.js';
import { Returns } from '../shared/openapi-response.js';
import { breakEvenView, rentRollView, reorderView } from './forecast.schemas.js';
import { ForecastService } from './forecast.service.js';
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

@Controller('forecasts')
export class ForecastController {
  constructor(private readonly forecasts: ForecastService) {}

  @Get('rent-roll')
  @Returns(rentRollView)
  @SignedIn()
  rentRoll(@CurrentUser() me: SessionUser) {
    return this.forecasts.rentRoll(me);
  }

  @Get('break-even')
  @Returns(breakEvenView)
  @SignedIn()
  breakEven(@CurrentUser() me: SessionUser) {
    return this.forecasts.breakEven(me);
  }

  @Get('reorder')
  @Returns(reorderView)
  @SignedIn()
  reorder(@CurrentUser() me: SessionUser) {
    return this.forecasts.reorder(me);
  }
}
