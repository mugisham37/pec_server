import { Controller, Get, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { asOfQuery, balanceSheetQuery, drillQuery, overviewQuery, pnlQuery, spanQuery } from '../finance.schemas.js';
import { ReportsService } from './reports.service.js';

@Controller()
export class ReportsController {
  constructor(private readonly service: ReportsService) {}

  @Get('finance/overview')
  @Can('transactions', 'view')
  overview(@CurrentUser() me: SessionUser, @Query({ schema: overviewQuery }) q: z.output<typeof overviewQuery>) {
    return this.service.overview(me, q);
  }

  @Get('reports/pnl')
  @Can('reports', 'view')
  pnl(@CurrentUser() me: SessionUser, @Query({ schema: pnlQuery }) q: z.output<typeof pnlQuery>) {
    return this.service.pnl(me, q);
  }

  @Get('reports/pnl/drill')
  @Can('reports', 'view')
  drill(@CurrentUser() me: SessionUser, @Query({ schema: drillQuery }) q: z.output<typeof drillQuery>) {
    return this.service.drill(me, q);
  }

  @Get('reports/trial-balance')
  @Can('reports', 'view')
  trialBalance(@CurrentUser() me: SessionUser, @Query({ schema: asOfQuery }) q: z.output<typeof asOfQuery>) {
    return this.service.trialBalance(me, q.asOf);
  }

  @Get('reports/balance-sheet')
  @Can('reports', 'view')
  balanceSheet(@CurrentUser() me: SessionUser, @Query({ schema: balanceSheetQuery }) q: z.output<typeof balanceSheetQuery>) {
    return this.service.balanceSheet(me, q.compareAsOf, q.asOf);
  }

  @Get('reports/cash-flow')
  @Can('reports', 'view')
  cashFlow(@CurrentUser() me: SessionUser, @Query({ schema: spanQuery }) q: z.output<typeof spanQuery>) {
    return this.service.cashFlow(me, q.from, q.to);
  }

  @Get('reports/aging')
  @Can('reports', 'view')
  aging(@CurrentUser() me: SessionUser, @Query({ schema: asOfQuery }) q: z.output<typeof asOfQuery>) {
    return this.service.aging(me, q.asOf);
  }
}
