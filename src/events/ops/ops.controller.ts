import { Body, Controller, Get, Headers, Param, Patch, Post, Query, StreamableFile, UseInterceptors } from '@nestjs/common';
import { z } from 'zod';
import { PublicCompanyInterceptor } from '../../checkout/public-company.interceptor.js';
import { ifMatch } from '../../identity/users.controller.js';
import { AccountRoute, Can, CurrentUser, Public } from '../../shared/auth/decorators.js';
import type { SessionUser } from '../../shared/auth/session-user.js';
import { Idempotent } from '../../shared/idempotency/index.js';
import * as s from './kinds.js';
import { OpsService } from './ops.service.js';
import { TicketsService } from './tickets.service.js';

const Id = () => Param('id', { schema: z.uuid() });
const Slug = () => Param('slug', { schema: z.string().max(120) });
const Code = (name = 'code') => Param(name, { schema: s.codeParam });
const ticketAction = z.enum(['transfer', 'name-change', 'upgrade', 'exchange', 'refund']);
const decideBody = z.object({ reason: z.string().max(500).optional() });
const partnerBody = z.object({ code: z.string().regex(/^\d{6}$/).optional().or(z.literal('').transform(() => undefined)),  name: z.string().max(120).optional(), reason: z.string().max(1000).optional(), note: z.string().max(1000).optional() });

@Controller('event-ops')
export class OpsController {
  constructor(
    private readonly ops: OpsService,
    private readonly tickets: TicketsService,
  ) {}

  @Get('records')
  @Can('events', 'view')
  list(@Query({ schema: s.listQuery }) q: z.output<typeof s.listQuery>) {
    return this.ops.list(q.kind, q.event);
  }

  @Post('records')
  @Idempotent()
  @Can('events', 'create')
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.recordBody }) body: z.output<typeof s.recordBody>) {
    return this.ops.create(me, body);
  }

  @Patch('records/:id')
  @Can('events', 'edit')
  update(@CurrentUser() me: SessionUser, @Id() id: string, @Body({ schema: s.patchBody }) body: z.output<typeof s.patchBody>, @Headers('if-match') match?: string) {
    return this.ops.update(me, id, body, ifMatch(match));
  }

  @Post('records/:id/actions/:action')
  @Idempotent()
  @Can('events', 'view')
  act(@CurrentUser() me: SessionUser, @Id() id: string, @Param('action', { schema: s.actionParam }) action: string, @Body({ schema: s.actionBody }) body: s.ActionInput) {
    return this.ops.act(me, id, action, body);
  }

  @Get('events/:slug/dashboard')
  @Can('events', 'view')
  dashboard(@CurrentUser() me: SessionUser, @Slug() slug: string) {
    return this.ops.dashboard(me, slug);
  }

  @Post('events/:slug/migrate-income')
  @Can('events', 'edit')
  migrate(@CurrentUser() me: SessionUser, @Slug() slug: string) {
    return this.ops.migrateIncome(me, slug);
  }

  @Post('events/:slug/offer-choice')
  @Idempotent()
  @Can('events', 'edit')
  choice(@CurrentUser() me: SessionUser, @Slug() slug: string) {
    return this.ops.offerChoice(me, slug);
  }

  @Post('events/:slug/survey')
  @Idempotent()
  @Can('events', 'edit')
  survey(@CurrentUser() me: SessionUser, @Slug() slug: string) {
    return this.ops.sendSurvey(me, slug);
  }

  @Post('events/:slug/cashup')
  @Idempotent()
  @Can('events', 'sell')
  cashup(@CurrentUser() me: SessionUser, @Slug() slug: string, @Body({ schema: s.cashupBody }) body: z.output<typeof s.cashupBody>) {
    return this.ops.cashup(me, slug, BigInt(body.counted), body.note);
  }

  @Post('events/:slug/gate')
  @Can('events', 'check-in')
  gate(@CurrentUser() me: SessionUser, @Slug() slug: string, @Body({ schema: s.gateBody }) body: z.output<typeof s.gateBody>) {
    return this.tickets.gate(me, slug, body);
  }

  @Get('events/:slug/occupancy')
  @Can('events', 'check-in')
  occupancy(@CurrentUser() me: SessionUser, @Slug() slug: string) {
    return this.tickets.occupancy(me, slug);
  }

  @Post('tickets/:code/:action')
  @Idempotent()
  @Can('events', 'edit')
  ticket(@CurrentUser() me: SessionUser, @Code() code: string, @Param('action', { schema: ticketAction }) action: z.output<typeof ticketAction>, @Body({ schema: s.ticketActionBody }) body: z.output<typeof s.ticketActionBody>) {
    return this.tickets.act(me, code, action, body);
  }

  @Post('requests/:id/approve')
  @Idempotent()
  @Can('events', 'edit')
  approve(@CurrentUser() me: SessionUser, @Id() id: string) {
    return this.tickets.decide(me, id, true);
  }

  @Post('requests/:id/reject')
  @Can('events', 'edit')
  reject(@CurrentUser() me: SessionUser, @Id() id: string, @Body({ schema: decideBody }) body: z.output<typeof decideBody>) {
    return this.tickets.decide(me, id, false, body.reason);
  }
}

@Public()
@UseInterceptors(PublicCompanyInterceptor)
@Controller('api/public/v1')
export class OpsPublicController {
  constructor(private readonly tickets: TicketsService) {}

  @Post('events/:slug/notify')
  notify(@Slug() slug: string, @Body({ schema: s.notifyBody }) body: z.output<typeof s.notifyBody>) {
    return this.tickets.notifyMe(slug, body);
  }

  @Get('tickets/order/:token')
  order(@Param('token', { schema: z.uuid() }) token: string) {
    return this.tickets.orderTickets(token);
  }

  @Get('tickets/:code')
  ticket(@Code() code: string) {
    return this.tickets.publicTicket(code);
  }

  @Get('tickets/:code/wallet/apple')
  async apple(@Code() code: string) {
    const { file } = await this.tickets.wallet(code, 'apple');
    return new StreamableFile(file!, { type: 'application/vnd.apple.pkpass', disposition: 'attachment; filename="ticket.pkpass"' });
  }

  @Get('tickets/:code/wallet/google')
  async google(@Code() code: string) {
    return (await this.tickets.wallet(code, 'google')).json;
  }

  @Get('event-links/:code')
  link(@Code() code: string) {
    return this.tickets.link(code);
  }

  @Post('event-links/:code')
  answer(@Code() code: string, @Body({ schema: s.answerBody }) body: z.output<typeof s.answerBody>) {
    return this.tickets.answer(code, body);
  }
}

@Controller('api/account/v1')
export class OpsAccountController {
  constructor(
    private readonly tickets: TicketsService,
    private readonly ops: OpsService,
  ) {}

  @AccountRoute()
  @Get('buyer/tickets')
  myTickets() {
    return this.tickets.myTickets();
  }

  @AccountRoute()
  @Get('buyer/tickets/:id')
  myTicket(@Id() id: string) {
    return this.tickets.myTickets(id);
  }

  @AccountRoute()
  @Post('buyer/tickets/:id/:action')
  @Idempotent()
  change(@Id() id: string, @Param('action', { schema: ticketAction }) action: z.output<typeof ticketAction>, @Body({ schema: s.ticketActionBody }) body: z.output<typeof s.ticketActionBody>) {
    return this.tickets.myAction(id, action, body);
  }

  @AccountRoute()
  @Get('buyer/transfers')
  requests() {
    return this.tickets.myRequests();
  }

  @AccountRoute()
  @Get('buyer/waitlist')
  waitlist() {
    return this.tickets.myWaitlist();
  }

  @AccountRoute()
  @Post('buyer/waitlist/:id/cancel')
  leave(@Id() id: string) {
    return this.tickets.leaveWaitlist(id);
  }

  @AccountRoute()
  @Get('partner/contracts')
  contracts() {
    return this.ops.partnerList('contracts');
  }

  @AccountRoute()
  @Get('partner/settlements')
  settlements() {
    return this.ops.partnerList('settlements');
  }

  @AccountRoute()
  @Get('partner/deliverables')
  deliverables() {
    return this.ops.partnerList('deliverables');
  }

  @AccountRoute()
  @Post('partner/contracts/:id/:verb')
  contract(@Id() id: string, @Param('verb', { schema: z.enum(['sign', 'decline', 'send-code']) }) verb: 'sign' | 'decline' | 'send-code', @Body({ schema: partnerBody }) body: z.output<typeof partnerBody>) {
    return this.ops.partnerAct(id, verb, body);
  }

  @AccountRoute()
  @Post('partner/settlements/:id/:verb')
  settlement(@Id() id: string, @Param('verb', { schema: z.enum(['approve', 'query']) }) verb: 'approve' | 'query', @Body({ schema: partnerBody }) body: z.output<typeof partnerBody>) {
    return this.ops.partnerAct(id, verb, body);
  }

  @AccountRoute()
  @Post('partner/deliverables/:id/complete')
  complete(@Id() id: string, @Body({ schema: partnerBody }) body: z.output<typeof partnerBody>) {
    return this.ops.partnerAct(id, 'complete', body);
  }

  @AccountRoute()
  @Get('agent/allocations')
  allocations() {
    return this.ops.agentAllocations();
  }

  @AccountRoute()
  @Get('agent/allocations/:id')
  allocation(@Id() id: string) {
    return this.ops.agentAllocations(id);
  }

  @AccountRoute()
  @Post('agent/allocations/:id/sell')
  @Idempotent()
  agentSell(@Id() id: string, @Body({ schema: s.agentSaleBody }) body: z.output<typeof s.agentSaleBody>) {
    return this.ops.agentSell(id, body);
  }

  @AccountRoute()
  @Get('agent/sales')
  agentSales() {
    return this.ops.agentSales();
  }

  @AccountRoute()
  @Get('agent/float')
  agentFloat() {
    return this.ops.agentFloat();
  }
}
