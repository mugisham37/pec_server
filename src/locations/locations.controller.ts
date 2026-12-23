import { Body, Controller, Delete, Get, Headers, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import * as s from './locations.schemas.js';
import { LocationsService } from './locations.service.js';

const Id = (name = 'id') => Param(name, { schema: s.idParam });

/** Writes are checked per location kind in the service. */
@Controller('locations')
export class LocationsController {
  constructor(private readonly locations: LocationsService) {}

  @Get()
  @SignedIn()
  tree(@Query({ schema: s.treeQuery }) q: z.output<typeof s.treeQuery>) {
    return this.locations.tree(q);
  }

  @Post()
  @SignedIn()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.createBody }) body: z.output<typeof s.createBody>) {
    return this.locations.create(me, body);
  }

  @Patch(':id')
  @SignedIn()
  update(@CurrentUser() me: SessionUser, @Id() id: string, @Body({ schema: s.updateBody }) body: z.output<typeof s.updateBody>, @Headers('if-match') match?: string) {
    return this.locations.update(me, id, body, ifMatch(match));
  }

  @Post(':id/move')
  @SignedIn()
  move(@CurrentUser() me: SessionUser, @Id() id: string, @Body({ schema: s.moveBody }) body: z.output<typeof s.moveBody>) {
    return this.locations.move(me, id, body);
  }

  @Delete(':id')
  @SignedIn()
  archive(@CurrentUser() me: SessionUser, @Id() id: string) {
    return this.locations.archive(me, id);
  }

  @Get('venues/:venueId/seat-map')
  @Can('events', 'view')
  seatMap(@Id('venueId') venueId: string) {
    return this.locations.seatMap(venueId);
  }

  @Put('venues/:venueId/seat-map')
  @SignedIn()
  saveSeatMap(@CurrentUser() me: SessionUser, @Id('venueId') venueId: string, @Body({ schema: s.seatMapBody }) body: z.output<typeof s.seatMapBody>) {
    return this.locations.saveSeatMap(me, venueId, body);
  }
}
