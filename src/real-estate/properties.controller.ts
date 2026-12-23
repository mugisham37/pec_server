import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { PropertiesService } from './properties.service.js';
import * as s from './real-estate.schemas.js';

@Controller()
export class PropertiesController {
  constructor(private readonly service: PropertiesService) {}

  @Get('properties')
  @Can('real-estate', 'view')
  list(@Query({ schema: s.propertiesQuery }) query: s.In<typeof s.propertiesQuery>) {
    return this.service.list(query);
  }

  @Get('properties/cards')
  @Can('real-estate', 'view')
  cards(@Query({ schema: s.cardsQuery }) query: s.In<typeof s.cardsQuery>) {
    return this.service.cards(query);
  }

  @Get('properties/:slug')
  @Can('real-estate', 'view')
  detail(@Param('slug', { schema: s.slug }) slug: string) {
    return this.service.detail(slug);
  }

  @Get('properties/:slug/units/:label')
  @Can('real-estate', 'view')
  unit(@Param('slug', { schema: s.slug }) slug: string, @Param('label', { schema: s.ref }) label: string) {
    return this.service.unitDetail(slug, label);
  }

  @Post('properties')
  @Can('real-estate', 'create')
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.createPropertySchema }) body: s.In<typeof s.createPropertySchema>) {
    return this.service.create(me, body);
  }

  @Post('properties/:id/units')
  @Can('real-estate', 'create')
  @Idempotent()
  addUnits(@CurrentUser() me: SessionUser, @Param('id', { schema: s.uuid }) id: string, @Body({ schema: s.newUnits }) body: s.In<typeof s.newUnits>) {
    return this.service.addUnits(me, id, body);
  }

  @Patch('units/:id')
  @Can('real-estate', 'edit')
  updateUnit(@CurrentUser() me: SessionUser, @Param('id', { schema: s.uuid }) id: string, @Body({ schema: s.updateUnitSchema }) body: s.In<typeof s.updateUnitSchema>, @Headers('if-match') match?: string) {
    return this.service.updateUnit(me, id, body, ifMatch(match));
  }

  @Delete('units/:id')
  @Can('real-estate', 'edit')
  removeUnit(@CurrentUser() me: SessionUser, @Param('id', { schema: s.uuid }) id: string) {
    return this.service.removeUnit(me, id);
  }

  @Post('units/:id/restore')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  restoreUnit(@CurrentUser() me: SessionUser, @Param('id', { schema: s.uuid }) id: string) {
    return this.service.restoreUnit(me, id);
  }

  @Post('properties/:id/archive')
  @HttpCode(200)
  @Can('real-estate', 'edit')
  archive(@CurrentUser() me: SessionUser, @Param('id', { schema: s.uuid }) id: string, @Body({ schema: s.archiveSchema }) body: s.In<typeof s.archiveSchema>) {
    return this.service.setArchived(me, id, body.archived);
  }

  @Patch('properties/:id')
  @Can('real-estate', 'edit')
  update(@CurrentUser() me: SessionUser, @Param('id', { schema: s.uuid }) id: string, @Body({ schema: s.updatePropertySchema }) body: s.In<typeof s.updatePropertySchema>, @Headers('if-match') match?: string) {
    return this.service.update(me, id, body, ifMatch(match));
  }

  @Get('landlords')
  @Can('real-estate', 'view')
  landlords(@Query({ schema: s.listQuery }) query: s.In<typeof s.listQuery>) {
    return this.service.landlords(query);
  }

  @Post('landlords')
  @Can('real-estate', 'create')
  @Idempotent()
  createLandlord(@CurrentUser() me: SessionUser, @Body({ schema: s.createLandlordSchema }) body: s.In<typeof s.createLandlordSchema>) {
    return this.service.createLandlord(me, body);
  }
}
