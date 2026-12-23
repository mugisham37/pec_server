import { Body, Controller, Get, Post, Query } from '@nestjs/common';
import { z } from 'zod';
import { pageQuerySchema } from '../pagination.js';
import { CommentsService } from './comments.service.js';
import { SignedIn } from '../auth/decorators.js';

const target = { entityType: z.string().regex(/^[a-z-]{2,40}$/), entityId: z.uuid() };
const listSchema = pageQuerySchema.extend(target);
const createSchema = z.object({ ...target, text: z.string().trim().min(1, 'Write something before posting.').max(2000) });

@SignedIn()
@Controller('comments')
export class CommentsController {
  constructor(private readonly comments: CommentsService) {}

  @Get()
  list(@Query({ schema: listSchema }) { entityType, entityId, ...page }: z.infer<typeof listSchema>) {
    return this.comments.list({ entityType, entityId }, page);
  }

  @Post()
  add(@Body({ schema: createSchema }) { text, ...record }: z.infer<typeof createSchema>) {
    return this.comments.add(record, text);
  }
}
