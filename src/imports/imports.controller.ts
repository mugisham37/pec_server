import { Body, Controller, Get, HttpCode, Param, Patch, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Idempotent } from '../shared/idempotency/index.js';
import { pageQuerySchema, type PageQuery } from '../shared/pagination.js';
import { ImportType } from '../domain/import.js';
import { createImportSchema, updateImportSchema } from './imports.schemas.js';
import { ImportsService } from './imports.service.js';

const id = z.uuid();

/** Who may import depends on the type (`canImport`), so the service checks, not `@Can`. */
@SignedIn()
@Controller('imports')
export class ImportsController {
  constructor(private readonly imports: ImportsService) {}

  @Get()
  list(@CurrentUser() me: SessionUser, @Query({ schema: pageQuerySchema }) query: PageQuery) {
    return this.imports.list(me, query);
  }

  @Get('context')
  context(@CurrentUser() me: SessionUser, @Query('type', { schema: ImportType }) type: ImportType) {
    return this.imports.context(me, type);
  }

  @Get(':id')
  get(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) jobId: string) {
    return this.imports.get(me, jobId);
  }

  @Post()
  @Idempotent()
  create(@CurrentUser() me: SessionUser, @Body({ schema: createImportSchema }) body: z.output<typeof createImportSchema>) {
    return this.imports.create(me, body);
  }

  @Patch(':id')
  update(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) jobId: string, @Body({ schema: updateImportSchema }) body: z.output<typeof updateImportSchema>) {
    return this.imports.update(me, jobId, body);
  }

  @Post(':id/check')
  @HttpCode(200)
  check(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) jobId: string) {
    return this.imports.check(me, jobId);
  }

  @Post(':id/run')
  @HttpCode(202)
  @Idempotent()
  run(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) jobId: string) {
    return this.imports.run(me, jobId);
  }

  @Get(':id/undo-preview')
  undoPreview(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) jobId: string) {
    return this.imports.undoPreview(me, jobId);
  }

  @Post(':id/undo')
  @HttpCode(200)
  @Idempotent()
  undo(@CurrentUser() me: SessionUser, @Param('id', { schema: id }) jobId: string) {
    return this.imports.undo(me, jobId);
  }
}
