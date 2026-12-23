import { Controller, Get, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { HomeService } from './home.service.js';
import * as s from './operations.schemas.js';

@Controller()
export class HomeController {
  constructor(private readonly home: HomeService) {}

  @Get('home/kpis')
  @SignedIn()
  kpis(@CurrentUser() me: SessionUser, @Query({ schema: s.kpiQuery }) q: z.output<typeof s.kpiQuery>) {
    return this.home.kpis(me, q.range);
  }

  @Get('home/tasks')
  @SignedIn()
  tasks(@CurrentUser() me: SessionUser) {
    return this.home.tasks(me);
  }

  @Get('home/upcoming-events')
  @Can('events', 'view')
  events(@CurrentUser() me: SessionUser, @Query({ schema: s.daysQuery }) q: z.output<typeof s.daysQuery>) {
    return this.home.upcomingEvents(me, q.days);
  }

  @Get('home/my-requests')
  @SignedIn()
  requests(@CurrentUser() me: SessionUser) {
    return this.home.myRequests(me);
  }

  @Get('home/activity')
  @SignedIn()
  activity(@CurrentUser() me: SessionUser, @Query({ schema: s.limitQuery }) q: z.output<typeof s.limitQuery>) {
    return this.home.activity(me, q.limit);
  }

  @Get('company/overview')
  @Can('reports', 'view')
  overview(@CurrentUser() me: SessionUser, @Query({ schema: s.overviewQuery }) q: z.output<typeof s.overviewQuery>) {
    return this.home.overview(me, { from: q.from, to: q.to }, { from: q.prevFrom, to: q.prevTo });
  }

  @Get('company/series')
  @Can('reports', 'view')
  series(@CurrentUser() me: SessionUser, @Query({ schema: s.seriesQuery }) q: z.output<typeof s.seriesQuery>) {
    return this.home.series(me, q.anchor, q.months);
  }
}
