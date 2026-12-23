import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { pageQuerySchema } from '../shared/pagination.js';
import { BoxOfficeService } from './box-office.service.js';
import { CheckInService } from './checkin.service.js';
import { EventsReadService } from './events-read.service.js';
import { EventsService } from './events.service.js';
import * as s from './events.schemas.js';

const listQuery = pageQuerySchema.extend(s.listQuery.shape);
const slug = { schema: s.slugParam };
const id = { schema: s.uuid };

@Controller('events')
export class EventsController {
  constructor(
    private readonly events: EventsService,
    private readonly reads: EventsReadService,
    private readonly box: BoxOfficeService,
    private readonly door: CheckInService,
  ) {}

  @Get()
  @Can('events', 'view')
  list(@Query({ schema: listQuery }) query: z.output<typeof listQuery>) {
    return this.reads.list(query);
  }

  @Get('overview')
  @Can('events', 'view')
  overview(@Query({ schema: s.overviewQuery }) q: z.output<typeof s.overviewQuery>) {
    return this.reads.overview(q.date, q.grain);
  }

  @Get('venues')
  @Can('events', 'view')
  venues() {
    return this.events.venues();
  }

  @Post('venues')
  @Can('events', 'create')
  createVenue(@CurrentUser() me: SessionUser, @Body({ schema: s.venueSchema }) body: z.output<typeof s.venueSchema>) {
    return this.events.createVenue(me, body);
  }

  @Patch('venues/:id')
  @Can('events', 'edit')
  updateVenue(
    @CurrentUser() me: SessionUser,
    @Param('id', id) venueId: string,
    @Body({ schema: s.venuePatch }) body: z.output<typeof s.venuePatch>,
    @Headers('if-match') match?: string,
  ) {
    return this.events.updateVenue(me, venueId, body, ifMatch(match));
  }

  @Delete('venues/:id')
  @HttpCode(204)
  @Can('events', 'delete')
  async deleteVenue(@CurrentUser() me: SessionUser, @Param('id', id) venueId: string) {
    await this.events.deleteVenue(me, venueId);
  }

  @Get('assignees')
  @Can('events', 'create')
  assignees(@CurrentUser() me: SessionUser) {
    return this.events.assignees(me);
  }

  @Get('price-suggestions')
  @Can('events', 'view')
  prices(@Query({ schema: s.priceQuery }) q: z.output<typeof s.priceQuery>) {
    return this.reads.priceSuggestions(q.type);
  }

  @Post()
  @Idempotent()
  @Can('events', 'create')
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.basicsSchema }) body: s.Basics) {
    return this.events.create(me, body);
  }

  @Get(':slug')
  @Can('events', 'view')
  get(@Param('slug', slug) key: string) {
    return this.reads.get(key);
  }

  @Get(':slug/sales')
  @Can('events', 'view')
  sales(@Param('slug', slug) key: string, @Query({ schema: s.salesQuery }) q: z.output<typeof s.salesQuery>) {
    return this.reads.sales(key, q);
  }

  @Get(':slug/attendees')
  @Can('events', 'view')
  attendees(@Param('slug', slug) key: string, @Query({ schema: s.attendeesQuery }) q: z.output<typeof s.attendeesQuery>) {
    return this.reads.attendees(key, q);
  }

  @Get(':slug/linkable-bills')
  @Can('events', 'edit')
  linkableBills(@Query({ schema: s.linkableBillsQuery }) q: z.output<typeof s.linkableBillsQuery>) {
    return this.reads.linkableBills(q);
  }

  @Put(':slug/bills/:billId')
  @Can('events', 'edit')
  linkBill(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Param('billId', id) billId: string, @Body({ schema: s.linkBillSchema }) body: z.output<typeof s.linkBillSchema>) {
    return this.events.linkBill(me, key, billId, body.budgetCategory);
  }

  @Delete(':slug/bills/:billId')
  @HttpCode(204)
  @Can('events', 'edit')
  async unlinkBill(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Param('billId', id) billId: string) {
    await this.events.unlinkBill(me, key, billId);
  }

  @Get(':slug/history')
  @Can('events', 'view')
  history(@Param('slug', slug) key: string) {
    return this.reads.history(key);
  }

  @Get(':slug/report')
  @Can('events', 'view')
  report(@Param('slug', slug) key: string) {
    return this.reads.report(key);
  }

  @Put(':slug/setup/:step')
  @Can('events', 'edit')
  setup(
    @CurrentUser() me: SessionUser,
    @Param('slug', slug) key: string,
    @Param('step', { schema: s.stepParam }) step: z.output<typeof s.stepParam>,
    @Body() body: unknown,
    @Headers('if-match') match?: string,
  ) {
    // The body's shape depends on the step, so it is parsed here instead of by the pipe.
    const parsed = s.setupSteps[step].safeParse(body);
    if (!parsed.success)
      throw new AppError(
        'invalid',
        'Check the highlighted fields.',
        parsed.error.issues.map((i) => ({ field: i.path.join('.'), message: i.message })),
      );
    return this.events.saveSetup(me, key, step, parsed.data as never, ifMatch(match));
  }

  @Post(':slug/publish')
  @HttpCode(200)
  @Can('events', 'edit')
  publish(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Headers('if-match') match?: string) {
    return this.events.publish(me, key, ifMatch(match));
  }

  @Delete(':slug')
  @Can('events', 'delete')
  discard(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string) {
    return this.events.discard(me, key);
  }

  @Post(':slug/restore')
  @HttpCode(200)
  @Can('events', 'create')
  restore(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string) {
    return this.events.restore(me, key);
  }

  @Post(':slug/duplicate')
  @Idempotent()
  @Can('events', 'create')
  duplicate(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.duplicateSchema }) body: z.output<typeof s.duplicateSchema>) {
    return this.events.duplicate(me, key, body.name, body.date);
  }

  @Post(':slug/postpone')
  @HttpCode(200)
  @Can('events', 'edit')
  postpone(
    @CurrentUser() me: SessionUser,
    @Param('slug', slug) key: string,
    @Body({ schema: s.postponeSchema }) body: z.output<typeof s.postponeSchema>,
    @Headers('if-match') match?: string,
  ) {
    return this.events.postpone(me, key, body, ifMatch(match));
  }

  @Post(':slug/cancel')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'edit')
  cancel(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.reasonSchema }) body: z.output<typeof s.reasonSchema>) {
    return this.box.cancel(me, key, body.reason);
  }

  @Post(':slug/close')
  @HttpCode(200)
  @Can('events', 'edit')
  close(
    @CurrentUser() me: SessionUser,
    @Param('slug', slug) key: string,
    @Body({ schema: s.closeSchema }) body: z.output<typeof s.closeSchema>,
    @Headers('if-match') match?: string,
  ) {
    return this.events.close(me, key, body.reason, ifMatch(match));
  }

  @Post(':slug/messages')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'edit')
  message(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.messageSchema }) body: z.output<typeof s.messageSchema>) {
    return this.box.message(me, key, body.message, body.channel);
  }

  @Post(':slug/orders')
  @Idempotent()
  @Can('events', 'sell')
  sell(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.orderSchema }) body: s.OrderInput) {
    return this.box.sell(me, key, body);
  }

  @Post(':slug/income/:incomeId/received')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'edit')
  income(
    @CurrentUser() me: SessionUser,
    @Param('slug', slug) key: string,
    @Param('incomeId', id) incomeId: string,
    @Body({ schema: s.incomeSchema }) body: z.output<typeof s.incomeSchema>,
  ) {
    return this.box.markIncomeReceived(me, key, incomeId, body.accountId);
  }

  @Get(':slug/check-in/list')
  @Can('events', 'check-in')
  checkInList(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Query({ schema: s.sinceQuery }) q: z.output<typeof s.sinceQuery>) {
    return this.door.list(me, key, q.since);
  }

  @Get(':slug/check-in/context')
  @Can('events', 'check-in')
  doorContext(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string) {
    return this.door.context(me, key);
  }

  @Post(':slug/check-ins')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'check-in')
  checkIn(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.checkInSchema }) body: z.output<typeof s.checkInSchema>) {
    return this.door.checkIn(me, key, body);
  }

  @Post(':slug/check-ins/sync')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'check-in')
  sync(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.syncSchema }) body: z.output<typeof s.syncSchema>) {
    return this.door.sync(me, key, body.scans);
  }

  @Post(':slug/doors/open')
  @HttpCode(200)
  @Can('events', 'check-in')
  openDoors(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string) {
    return this.door.openDoors(me, key);
  }

  @Post(':slug/tasks')
  @Can('events', 'create')
  createTask(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.taskSchema }) body: z.output<typeof s.taskSchema>) {
    return this.events.createTask(me, key, body);
  }

  @Post(':slug/receipts')
  @Idempotent()
  @Can('events', 'edit')
  receipt(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.receiptSchema }) body: z.output<typeof s.receiptSchema>) {
    return this.events.addDocument(me, key, body);
  }

  @Post(':slug/documents')
  @Idempotent()
  @Can('events', 'edit')
  document(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.documentSchema }) body: z.output<typeof s.documentSchema>) {
    return this.events.addDocument(me, key, body);
  }

  @Post(':slug/receipt-reminders')
  @HttpCode(204)
  @Can('events', 'edit')
  async remind(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.reminderSchema }) body: z.output<typeof s.reminderSchema>) {
    await this.events.remind(me, key, body);
  }

  @Post(':slug/lessons')
  @Can('events', 'view')
  lesson(@CurrentUser() me: SessionUser, @Param('slug', slug) key: string, @Body({ schema: s.lessonSchema }) body: z.output<typeof s.lessonSchema>) {
    return this.events.addLesson(me, key, body.text);
  }
}

/** Ticket categories, sales, orders, check-ins, tasks and the box office live outside /events/:slug. */
@Controller()
export class TicketingController {
  constructor(
    private readonly events: EventsService,
    private readonly box: BoxOfficeService,
    private readonly door: CheckInService,
  ) {}

  @Post('ticket-types/:id/pause')
  @HttpCode(200)
  @Can('events', 'edit')
  pause(@CurrentUser() me: SessionUser, @Param('id', id) typeId: string, @Body({ schema: s.pauseSchema }) body: z.output<typeof s.pauseSchema>, @Headers('if-match') match?: string) {
    return this.events.setPaused(me, typeId, body.paused, ifMatch(match));
  }

  @Post('ticket-types/:id/quantity')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'edit')
  quantity(@CurrentUser() me: SessionUser, @Param('id', id) typeId: string, @Body({ schema: s.quantitySchema }) body: z.output<typeof s.quantitySchema>, @Headers('if-match') match?: string) {
    return this.events.addQuantity(me, typeId, body.extra, ifMatch(match));
  }

  @Get('box-office/sellable')
  @Can('events', 'sell')
  sellable(@CurrentUser() me: SessionUser) {
    return this.box.sellable(me);
  }

  @Get('box-office/buyers')
  @Can('events', 'sell')
  buyer(@CurrentUser() me: SessionUser, @Query({ schema: s.buyerQuery }) q: z.output<typeof s.buyerQuery>) {
    return this.box.lookupBuyer(me, q.phone);
  }

  @Get('box-office/shift')
  @Can('events', 'sell')
  shift(@CurrentUser() me: SessionUser) {
    return this.box.shift(me);
  }

  @Get('ticket-orders/:orderRef')
  @Can('events', 'view')
  order(@Param('orderRef', { schema: s.refParam }) orderRef: string) {
    return this.box.order(orderRef);
  }

  @Post('ticket-orders/:orderRef/resend-sms')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'sell')
  resendSms(@CurrentUser() me: SessionUser, @Param('orderRef', { schema: s.refParam }) orderRef: string) {
    return this.box.resendSms(me, orderRef);
  }

  @Post('ticket-sales/:id/refund')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'edit')
  refund(@CurrentUser() me: SessionUser, @Param('id', id) saleId: string, @Body({ schema: s.reasonSchema }) body: z.output<typeof s.reasonSchema>) {
    return this.box.refund(me, saleId, body.reason);
  }

  @Post('ticket-sales/:id/mark-paid')
  @HttpCode(200)
  @Idempotent()
  @Can('events', 'edit')
  markPaid(@CurrentUser() me: SessionUser, @Param('id', id) saleId: string, @Body({ schema: s.markPaidSchema }) body: z.output<typeof s.markPaidSchema>) {
    return this.box.markPaid(me, saleId, body.reference, body.accountId);
  }

  @Delete('check-ins/:id')
  @Can('events', 'check-in')
  undoCheckIn(@CurrentUser() me: SessionUser, @Param('id', id) checkInId: string) {
    return this.door.undo(me, checkInId);
  }

  @Patch('event-tasks/:id')
  @Can('events', 'view')
  taskDone(@CurrentUser() me: SessionUser, @Param('id', id) taskId: string, @Body({ schema: s.taskDoneSchema }) body: z.output<typeof s.taskDoneSchema>, @Headers('if-match') match?: string) {
    return this.events.setTaskDone(me, taskId, body.done, ifMatch(match));
  }

  @Delete('event-tasks/:id')
  @HttpCode(204)
  @Can('events', 'create')
  async removeTask(@CurrentUser() me: SessionUser, @Param('id', id) taskId: string) {
    await this.events.removeTask(me, taskId);
  }
}
