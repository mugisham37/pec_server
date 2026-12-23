import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AccountService } from './account/account.service.js';
import { DataRequestsService } from './data-requests.service.js';
import * as s from './parties.schemas.js';
import { PartyRecordsService } from './parties.service.js';
import { TimelineService } from './timeline.service.js';

const id = z.uuid();

@Controller('parties')
export class PartiesController {
  constructor(
    private readonly parties: PartyRecordsService,
    private readonly accounts: AccountService,
    private readonly requests: DataRequestsService,
    private readonly timeline: TimelineService,
  ) {}

  @Can('parties', 'view')
  @Get()
  list(@Query({ schema: s.partiesQuery }) q: z.output<typeof s.partiesQuery>) {
    return this.parties.list(q);
  }

  @Can('parties', 'view')
  @Get('duplicates')
  duplicates() {
    return this.parties.duplicates();
  }

  @Can('parties', 'view')
  @Get('data-requests')
  dataRequests(@Query({ schema: z.object({ partyId: z.uuid().optional() }) }) q: { partyId?: string }) {
    return this.requests.list(q.partyId);
  }

  @Can('parties', 'delete')
  @Post('data-requests/:requestId/decide')
  @HttpCode(200)
  decide(@CurrentUser() me: SessionUser, @Param('requestId', { schema: id }) requestId: string, @Body({ schema: s.dataDecisionBody }) body: z.output<typeof s.dataDecisionBody>) {
    return this.requests.decide(me, requestId, body.approve, body.note);
  }

  @Can('parties', 'export')
  @Get('data-requests/:requestId/download')
  download(@Param('requestId', { schema: id }) requestId: string) {
    return this.requests.download(requestId);
  }

  @Can('parties', 'delete')
  @Post('merge')
  @HttpCode(200)
  merge(@Body({ schema: s.mergeBody }) body: z.output<typeof s.mergeBody>) {
    return this.parties.merge(body);
  }

  @Can('parties', 'view')
  @Get(':id')
  get(@Param('id', { schema: id }) partyId: string) {
    return this.parties.get(partyId);
  }

  @Can('parties', 'create')
  @Post()
  create(@Body({ schema: s.createPartyBody }) body: z.output<typeof s.createPartyBody>) {
    return this.parties.create(body);
  }

  @Can('parties', 'edit')
  @Patch(':id')
  update(@Param('id', { schema: id }) partyId: string, @Body({ schema: s.updatePartyBody }) body: z.output<typeof s.updatePartyBody>, @Headers('if-match') match?: string) {
    return this.parties.update(partyId, body, ifMatch(match));
  }

  @Can('parties', 'edit')
  @Post(':id/roles')
  @HttpCode(200)
  addRole(@Param('id', { schema: id }) partyId: string, @Body({ schema: s.roleBody }) body: z.output<typeof s.roleBody>) {
    return this.parties.setRole(partyId, body.role, 'active');
  }

  @Can('parties', 'edit')
  @Delete(':id/roles/:role')
  removeRole(@Param('id', { schema: id }) partyId: string, @Param('role', { schema: s.roleParam }) role: z.output<typeof s.roleParam>) {
    return this.parties.setRole(partyId, role, 'inactive');
  }

  @Can('parties', 'view')
  @Get(':id/timeline')
  activity(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) partyId: string) {
    return this.timeline.get(me, partyId);
  }

  /** Export and erasure run only after someone else approves (flow 36). */
  @Can('parties', 'export')
  @Post(':id/data-requests')
  raise(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) partyId: string, @Body({ schema: s.dataRequestBody }) body: z.output<typeof s.dataRequestBody>) {
    return this.requests.raiseByStaff(me, partyId, body.kind, body.reason);
  }

  @Can('parties', 'edit')
  @Post(':id/invite')
  @HttpCode(200)
  invite(@Param('id', { schema: id }) partyId: string) {
    return this.accounts.invite(partyId);
  }
}
