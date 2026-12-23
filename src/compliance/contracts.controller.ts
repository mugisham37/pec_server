import { Body, Controller, Delete, Get, Headers, HttpCode, Param, Patch, Post, Put, Query } from '@nestjs/common';
import type { z } from 'zod';
import { ifMatch } from '../identity/users.controller.js';
import { Can, CurrentUser } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import {
  archiveSchema, contractDocumentSchema, contractPatchSchema, contractSchema, contractsQuery, letEndSchema, ownerSchema, refParam, renewalSchema,
} from './compliance.schemas.js';
import { ContractsService } from './contracts.service.js';

@Controller('contracts')
export class ContractsController {
  constructor(private readonly contracts: ContractsService) {}

  @Get()
  @Can('contracts', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: contractsQuery }) query: z.output<typeof contractsQuery>) {
    return this.contracts.list(me, query);
  }

  @Get(':ref')
  @Can('contracts', 'view')
  get(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string) {
    return this.contracts.get(me, ref);
  }

  @Post()
  @Idempotent()
  @Can('contracts', 'create')
  create(@CurrentUser() me: SessionUser, @Body({ schema: contractSchema }) body: z.output<typeof contractSchema>) {
    return this.contracts.create(me, body);
  }

  @Patch(':ref')
  @Can('contracts', 'edit')
  update(
    @CurrentUser() me: SessionUser,
    @Param('ref', { schema: refParam }) ref: string,
    @Body({ schema: contractPatchSchema }) body: z.output<typeof contractPatchSchema>,
    @Headers('if-match') match?: string,
  ) {
    return this.contracts.update(me, ref, body, ifMatch(match));
  }

  @Delete(':ref')
  @HttpCode(204)
  @Can('contracts', 'edit')
  async remove(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string) {
    await this.contracts.remove(me, ref);
  }

  @Post(':ref/approval')
  @HttpCode(200)
  @Idempotent()
  @Can('contracts', 'edit')
  approval(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string) {
    return this.contracts.submitForApproval(me, ref);
  }

  @Post(':ref/signed')
  @HttpCode(200)
  @Can('contracts', 'edit')
  signed(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string) {
    return this.contracts.sign(me, ref);
  }

  @Post(':ref/signature-requests')
  @HttpCode(200)
  @Idempotent()
  @Can('contracts', 'edit')
  signatureRequest(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string) {
    return this.contracts.requestSignature(me, ref);
  }

  @Post(':ref/archive')
  @HttpCode(200)
  @Can('contracts', 'edit')
  archive(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string, @Body({ schema: archiveSchema }) body: z.output<typeof archiveSchema>) {
    return this.contracts.archive(me, ref, body.archived);
  }

  @Put(':ref/owner')
  @Can('contracts', 'edit')
  owner(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string, @Body({ schema: ownerSchema }) body: z.output<typeof ownerSchema>, @Headers('if-match') match?: string) {
    return this.contracts.changeOwner(me, ref, body.ownerId, ifMatch(match));
  }

  @Post(':ref/let-end')
  @HttpCode(200)
  @Can('contracts', 'edit')
  letEnd(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string, @Body({ schema: letEndSchema }) body: z.output<typeof letEndSchema>) {
    return this.contracts.letEnd(me, ref, body.reason);
  }

  @Delete(':ref/let-end')
  @Can('contracts', 'edit')
  undoLetEnd(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string) {
    return this.contracts.undoLetEnd(me, ref);
  }

  @Post(':ref/renewals')
  @Idempotent()
  @Can('contracts', 'edit')
  renew(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string, @Body({ schema: renewalSchema }) body: z.output<typeof renewalSchema>) {
    return this.contracts.renew(me, ref, body);
  }

  @Post(':ref/duplicate')
  @Idempotent()
  @Can('contracts', 'edit')
  duplicate(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string) {
    return this.contracts.duplicate(me, ref);
  }

  @Post(':ref/documents')
  @Idempotent()
  @Can('contracts', 'edit')
  document(@CurrentUser() me: SessionUser, @Param('ref', { schema: refParam }) ref: string, @Body({ schema: contractDocumentSchema }) body: z.output<typeof contractDocumentSchema>) {
    return this.contracts.addDocument(me, ref, body);
  }
}
