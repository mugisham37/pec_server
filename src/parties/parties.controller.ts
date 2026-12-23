import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { ifMatch } from '../identity/users.controller.js';
import { Can } from '../shared/auth/decorators.js';
import { AccountService } from './account/account.service.js';
import * as s from './parties.schemas.js';
import { PartyRecordsService } from './parties.service.js';

const id = z.uuid();

@Controller('parties')
export class PartiesController {
  constructor(
    private readonly parties: PartyRecordsService,
    private readonly accounts: AccountService,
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

  @Can('parties', 'export')
  @Get(':id/export')
  export(@Param('id', { schema: id }) partyId: string) {
    return this.parties.export(partyId);
  }

  @Can('parties', 'delete')
  @Post(':id/anonymise')
  @HttpCode(200)
  anonymise(@Param('id', { schema: id }) partyId: string, @Body({ schema: s.anonymiseBody }) body: z.output<typeof s.anonymiseBody>) {
    return this.parties.anonymise(partyId, body.reason);
  }

  @Can('parties', 'edit')
  @Post(':id/invite')
  @HttpCode(200)
  invite(@Param('id', { schema: id }) partyId: string) {
    return this.accounts.invite(partyId);
  }
}
