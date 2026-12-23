import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { AccountContext } from '../parties/account/account.context.js';
import { Throttle } from '@nestjs/throttler';
import { z } from 'zod';
import { AccountRoute, CurrentUser, Public, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { SupportService } from './support.service.js';
import * as s from './work.schemas.js';
import { WorkService } from './work.service.js';

const id = z.uuid();
const version = (match?: string) => Number(match?.replaceAll('"', '')) || undefined;

/** Signed-in staff; what each person may see or change is checked per item. */
@Controller('work-items')
export class WorkController {
  constructor(private readonly work: WorkService) {}

  @Get()
  @SignedIn()
  list(@CurrentUser() me: SessionUser, @Query({ schema: s.workQuery }) query: z.output<typeof s.workQuery>) {
    return this.work.list(me, query);
  }

  @Get(':id')
  @SignedIn()
  get(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) itemId: string) {
    return this.work.get(me, itemId);
  }

  @Post()
  @SignedIn()
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.createSchema }) body: z.output<typeof s.createSchema>) {
    return this.work.create(me, body);
  }

  /** Assignment, due date, priority, checklist, photos (document ids) and time spent. */
  @Patch(':id')
  @SignedIn()
  update(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) itemId: string, @Body({ schema: s.patchSchema }) body: z.output<typeof s.patchSchema>, @Headers('if-match') match?: string) {
    return this.work.update(me, itemId, body, version(match));
  }

  @Post(':id/status')
  @HttpCode(200)
  @SignedIn()
  status(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) itemId: string, @Body({ schema: s.statusSchema }) body: z.output<typeof s.statusSchema>, @Headers('if-match') match?: string) {
    return this.work.move(me, itemId, body.status, version(match));
  }

  @Post(':id/comments')
  @SignedIn()
  comment(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) itemId: string, @Body({ schema: s.commentSchema }) body: z.output<typeof s.commentSchema>) {
    return this.work.comment(me, itemId, body.text);
  }
}

@Controller('support-tickets')
export class SupportController {
  constructor(private readonly support: SupportService) {}

  @Get()
  @SignedIn()
  list(@CurrentUser() me: SessionUser, @Query({ schema: s.ticketsQuery }) query: z.output<typeof s.ticketsQuery>) {
    return this.support.list(me, query);
  }

  @Post()
  @SignedIn()
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.ticketSchema }) body: z.output<typeof s.ticketSchema>) {
    return this.support.create(me, body);
  }

  @Get(':id')
  @SignedIn()
  get(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) ticketId: string) {
    return this.support.get(me, ticketId);
  }

  @Post(':id/assign')
  @HttpCode(200)
  @SignedIn()
  assign(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) ticketId: string, @Body({ schema: s.assignSchema }) body: z.output<typeof s.assignSchema>) {
    return this.support.assign(me, ticketId, body.assigneeUserId);
  }

  @Post(':id/status')
  @HttpCode(200)
  @SignedIn()
  status(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) ticketId: string, @Body({ schema: s.statusSchema }) body: z.output<typeof s.statusSchema>) {
    return this.support.setStatus(me, ticketId, body.status);
  }

  @Post(':id/reply')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  reply(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) ticketId: string, @Body({ schema: s.replySchema }) body: z.output<typeof s.replySchema>) {
    return this.support.reply(me, ticketId, body.body);
  }
}

@Controller('api/public/v1/contact')
export class ContactController {
  constructor(private readonly support: SupportService) {}

  @Post()
  @Public()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  send(@Body({ schema: s.contactSchema }) body: z.output<typeof s.contactSchema>) {
    return this.support.contact(body);
  }
}

/** A party's own requests. */
@Controller('api/account/v1/support-tickets')
export class AccountSupportController {
  constructor(private readonly support: SupportService) {}

  @Get()
  @AccountRoute()
  list() {
    return this.support.listForParty(AccountContext.require().partyId);
  }

  @Get(':id')
  @AccountRoute()
  get(@Param('id', { schema: id }) ticketId: string) {
    return this.support.getForParty(AccountContext.require().partyId, ticketId);
  }

  @Post()
  @AccountRoute()
  @Throttle({ default: { limit: 5, ttl: 60_000 } })
  open(@Body({ schema: s.accountTicketSchema }) body: z.output<typeof s.accountTicketSchema>) {
    return this.support.openForParty(AccountContext.require().partyId, body);
  }

  @Post(':id/reply')
  @HttpCode(200)
  @AccountRoute()
  @Throttle({ default: { limit: 10, ttl: 60_000 } })
  reply(@Param('id', { schema: id }) ticketId: string, @Body({ schema: s.replySchema }) body: z.output<typeof s.replySchema>) {
    return this.support.replyForParty(AccountContext.require().partyId, ticketId, body.body);
  }

  @Post(':id/rate')
  @HttpCode(200)
  @AccountRoute()
  rate(@Param('id', { schema: id }) ticketId: string, @Body({ schema: s.ratingSchema }) body: z.output<typeof s.ratingSchema>) {
    return this.support.rateForParty(AccountContext.require().partyId, ticketId, body);
  }
}
