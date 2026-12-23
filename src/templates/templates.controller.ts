import { Body, Controller, Delete, Get, Headers, HttpCode, Ip, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { AccountContext } from '../parties/account/account.context.js';
import { AccountRoute, Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { SignaturesService } from './signatures.service.js';
import * as s from './templates.schemas.js';
import { TemplatesService } from './templates.service.js';

const id = z.uuid();

@Controller('document-templates')
export class TemplatesController {
  constructor(private readonly templates: TemplatesService) {}

  @Get()
  @Can('documents', 'view')
  list(@Query({ schema: s.templatesQuery }) query: z.output<typeof s.templatesQuery>) {
    return this.templates.list(query);
  }

  @Get(':id')
  @Can('documents', 'view')
  get(@Param('id', { schema: id }) templateId: string) {
    return this.templates.get(templateId);
  }

  @Post()
  @Can('settings', 'edit')
  create(@CurrentUser() me: SessionUser, @Body({ schema: s.templateSchema }) body: z.output<typeof s.templateSchema>) {
    return this.templates.create(me, body);
  }

  @Patch(':id')
  @Can('settings', 'edit')
  update(@Param('id', { schema: id }) templateId: string, @Body({ schema: s.templatePatchSchema }) body: z.output<typeof s.templatePatchSchema>, @Headers('if-match') match?: string) {
    return this.templates.update(templateId, body, Number(match?.replaceAll('"', '')) || undefined);
  }

  @Delete(':id')
  @HttpCode(204)
  @Can('settings', 'edit')
  remove(@Param('id', { schema: id }) templateId: string) {
    return this.templates.remove(templateId);
  }

  @Post(':id/render')
  @Can('documents', 'create')
  @Idempotent()
  render(@Param('id', { schema: id }) templateId: string, @Body({ schema: s.renderSchema }) body: z.output<typeof s.renderSchema>) {
    return this.templates.render(templateId, body);
  }
}

@Controller('signatures')
export class SignaturesController {
  constructor(private readonly signatures: SignaturesService) {}

  @Get()
  @Can('documents', 'view')
  list(@Query({ schema: s.signaturesQuery }) query: z.output<typeof s.signaturesQuery>) {
    return this.signatures.list(query.documentId);
  }

  @Post('requests')
  @Can('documents', 'edit')
  @Idempotent()
  request(@CurrentUser() me: SessionUser, @Body({ schema: s.requestSchema }) body: z.output<typeof s.requestSchema>) {
    return this.signatures.request(me, body);
  }

  @Get(':id/download')
  @SignedIn()
  download(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) signatureId: string) {
    return this.signatures.download(signatureId, { userId: me.userId });
  }

  @Post(':id/otp')
  @HttpCode(200)
  @SignedIn()
  code(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) signatureId: string) {
    return this.signatures.sendCode(signatureId, { userId: me.userId });
  }

  @Post(':id/sign')
  @HttpCode(200)
  @SignedIn()
  @Idempotent()
  sign(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) signatureId: string, @Body({ schema: s.signSchema }) body: z.output<typeof s.signSchema>, @Ip() ip: string) {
    return this.signatures.sign(signatureId, { userId: me.userId }, body, ip);
  }
}

/** A party signs what they were asked to. */
@Controller('api/account/v1/signatures')
export class AccountSignaturesController {
  constructor(private readonly signatures: SignaturesService) {}

  @Get()
  @AccountRoute()
  list() {
    return this.signatures.forParty(AccountContext.require().partyId);
  }

  @Get(':id/download')
  @AccountRoute()
  download(@Param('id', { schema: id }) signatureId: string) {
    return this.signatures.download(signatureId, { partyId: AccountContext.require().partyId });
  }

  @Post(':id/otp')
  @HttpCode(200)
  @AccountRoute()
  code(@Param('id', { schema: id }) signatureId: string) {
    return this.signatures.sendCode(signatureId, { partyId: AccountContext.require().partyId });
  }

  // A signed row refuses a second signature, so no idempotency key is needed.
  @Post(':id/sign')
  @HttpCode(200)
  @AccountRoute()
  sign(@Param('id', { schema: id }) signatureId: string, @Body({ schema: s.signSchema }) body: z.output<typeof s.signSchema>, @Ip() ip: string) {
    return this.signatures.sign(signatureId, { partyId: AccountContext.require().partyId }, body, ip);
  }
}
