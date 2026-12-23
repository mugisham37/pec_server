import { Body, Controller, Get, Headers, HttpCode, Param, Post, Put, Query } from '@nestjs/common';
import { z } from 'zod';
import { Can, CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { DocumentsService } from './documents.service.js';
import { documentsQuery, idsSchema, linkSchema, moveSchema, presignSchema, uploadSchema, versionSchema } from './records.schemas.js';

const id = z.uuid();

@Controller('uploads')
export class UploadsController {
  constructor(private readonly documents: DocumentsService) {}

  /** Presigned PUT into the company's own space; what is attached where is checked later. */
  @Post()
  @SignedIn()
  presign(@Body({ schema: presignSchema }) body: z.output<typeof presignSchema>) {
    return this.documents.presign(body);
  }
}

@Controller('documents')
export class DocumentsController {
  constructor(private readonly documents: DocumentsService) {}

  @Get()
  @Can('documents', 'view')
  list(@CurrentUser() me: SessionUser, @Query({ schema: documentsQuery }) query: z.output<typeof documentsQuery>) {
    return this.documents.list(me, query);
  }

  @Get('missing')
  @Can('documents', 'view')
  missing(@CurrentUser() me: SessionUser) {
    return this.documents.missing(me);
  }

  @Get(':id')
  @Can('documents', 'view')
  get(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) docId: string) {
    return this.documents.get(me, docId);
  }

  @Get(':id/download')
  @Can('documents', 'view')
  download(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) docId: string) {
    return this.documents.download(me, docId);
  }

  @Post()
  @Can('documents', 'create')
  @Idempotent()
  upload(@CurrentUser() me: SessionUser, @Body({ schema: uploadSchema }) body: z.output<typeof uploadSchema>) {
    return this.documents.upload(me, body);
  }

  @Post(':id/versions')
  @Can('documents', 'edit')
  @Idempotent()
  replace(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) docId: string, @Body({ schema: versionSchema }) body: z.output<typeof versionSchema>, @Headers('if-match') match?: string) {
    const version = Number(match?.replaceAll('"', ''));
    return this.documents.replace(me, docId, body.uploadKey, Number.isInteger(version) ? version : undefined);
  }

  @Post('move')
  @HttpCode(200)
  @Can('documents', 'edit')
  move(@CurrentUser() me: SessionUser, @Body({ schema: moveSchema }) body: z.output<typeof moveSchema>) {
    return this.documents.move(me, body.ids, body.folder);
  }

  @Post('delete')
  @HttpCode(200)
  @Can('documents', 'delete')
  remove(@CurrentUser() me: SessionUser, @Body({ schema: idsSchema }) body: z.output<typeof idsSchema>) {
    return this.documents.remove(me, body.ids);
  }

  @Post('restore')
  @HttpCode(200)
  @Can('documents', 'delete')
  restore(@CurrentUser() me: SessionUser, @Body({ schema: idsSchema }) body: z.output<typeof idsSchema>) {
    return this.documents.restore(me, body.ids);
  }

  @Put(':id/link')
  @Can('documents', 'edit')
  link(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) docId: string, @Body({ schema: linkSchema }) body: z.output<typeof linkSchema>, @Headers('if-match') match?: string) {
    const version = Number(match?.replaceAll('"', ''));
    return this.documents.setLink(me, docId, body.link, Number.isInteger(version) && version > 0 ? version : undefined);
  }

  @Post(':id/share-links')
  @Can('documents', 'view')
  share(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) docId: string) {
    return this.documents.shareLink(me, docId);
  }
}
