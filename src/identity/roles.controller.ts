import { ifMatch } from './users.controller.js';
import { Body, Controller, Get, Headers, Param, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { grantsSchema, limitSchema, pageQuery, roleParam, type PageQueryIn } from './identity.schemas.js';
import { RolesService } from './roles.service.js';
import type { RoleSlug } from '../domain/people.js';

@Controller('roles')
export class RolesController {
  constructor(private readonly roles: RolesService) {}

  @Get()
  @Can('users', 'view')
  list() {
    return this.roles.list();
  }

  @Put('grants')
  @Can('users', 'edit')
  saveGrants(@CurrentUser() me: SessionUser, @Body({ schema: grantsSchema }) body: z.output<typeof grantsSchema>) {
    return this.roles.saveGrants(me, body);
  }

  @Put(':slug/approval-limit')
  @Can('users', 'edit')
  setLimit(@CurrentUser() me: SessionUser, @Param('slug', { schema: roleParam }) slug: RoleSlug, @Body({ schema: limitSchema }) body: z.output<typeof limitSchema>, @Headers('if-match') match?: string) {
    return this.roles.setLimit(me, slug, body.approvalLimit, ifMatch(match));
  }

  @Get(':slug/versions')
  @Can('users', 'view')
  versions(@Param('slug', { schema: roleParam }) slug: RoleSlug, @Query({ schema: pageQuery }) query: PageQueryIn) {
    return this.roles.versions(slug, query);
  }
}
