import { Controller, Get, HttpCode, Param, Post, Query } from '@nestjs/common';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { CurrentUser, Public, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { CalendarService } from './calendar.service.js';

const range = z
  .object({ from: z.coerce.date(), to: z.coerce.date() })
  .refine((v) => v.to > v.from && v.to.getTime() - v.from.getTime() <= 100 * 86_400_000, 'Ask for at most 100 days.');

@Controller()
export class CalendarController {
  constructor(private readonly calendar: CalendarService) {}

  @Get('calendar')
  @SignedIn()
  async items(@CurrentUser() me: SessionUser, @Query({ schema: range }) q: z.output<typeof range>) {
    return { items: await this.calendar.items(me, q.from, q.to) };
  }

  @Post('calendar/feed')
  @HttpCode(200)
  @SignedIn()
  create(@CurrentUser() me: SessionUser) {
    return this.calendar.createFeed(me);
  }

  @Get('api/public/v1/calendar/:token')
  @Public()
  @Throttle({ default: { ttl: 60_000, limit: 30 } })
  async feed(@Param('token', { schema: z.string().max(120) }) token: string) {
    return new Response(await this.calendar.feed(token), { headers: { 'content-type': 'text/calendar; charset=utf-8', 'cache-control': 'private, max-age=900' } });
  }
}
