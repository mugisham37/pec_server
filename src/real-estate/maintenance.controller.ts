import { Body, Controller, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { MaintenanceService } from './maintenance.service.js';
import * as s from './real-estate.schemas.js';

@Controller('maintenance')
export class MaintenanceController {
  constructor(private readonly service: MaintenanceService) {}

  @Get()
  @Can('real-estate', 'view')
  list(@Query({ schema: s.ticketsQuery }) query: s.In<typeof s.ticketsQuery>) {
    return this.service.list(query);
  }

  @Get(':ref')
  @Can('real-estate', 'view')
  get(@Param('ref', { schema: s.ref }) ref: string) {
    return this.service.get(ref);
  }

  @Post()
  @Can('real-estate', 'create')
  @Idempotent()
  report(@CurrentUser() me: SessionUser, @Body({ schema: s.issueSchema }) body: s.In<typeof s.issueSchema>) {
    return this.service.report(me, body);
  }

  @Patch(':ref')
  @Can('real-estate', 'edit')
  update(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.ticketPatchSchema }) body: s.In<typeof s.ticketPatchSchema>, @Headers('if-match') match?: string) {
    return this.service.update(me, ref, body, ifMatch(match));
  }

  @Get(':ref/photos')
  @Can('real-estate', 'view')
  photos(@Param('ref', { schema: s.ref }) ref: string) {
    return this.service.photos(ref);
  }

  @Post(':ref/photos')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  @Idempotent()
  addPhotos(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.photosSchema }) body: s.In<typeof s.photosSchema>) {
    return this.service.addPhotos(me, ref, body.uploadKeys);
  }

  @Post(':ref/undo')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  undo(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    return this.service.undo(me, ref);
  }

  @Post(':ref/status')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  move(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.ticketStatusSchema }) body: s.In<typeof s.ticketStatusSchema>, @Headers('if-match') match?: string) {
    return this.service.move(me, ref, body.status, ifMatch(match));
  }

  @Post(':ref/close')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  @Idempotent()
  close(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string, @Body({ schema: s.closeSchema }) body: s.In<typeof s.closeSchema>) {
    return this.service.close(me, ref, body);
  }

  @Post(':ref/requisition')
  @Can('requisitions', 'create')
  @Idempotent()
  requisition(@CurrentUser() me: SessionUser, @Param('ref', { schema: s.ref }) ref: string) {
    return this.service.requestApproval(me, ref);
  }
}
