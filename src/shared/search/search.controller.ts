import { Controller, Get, Query } from '@nestjs/common';
import { z } from 'zod';
import { SearchService } from './search.service.js';
import { SignedIn } from '../auth/decorators.js';

const querySchema = z.object({ q: z.string().trim().min(2).max(80), limit: z.coerce.number().int().min(1).max(50).default(20) });

@SignedIn()
@Controller('search')
export class SearchController {
  constructor(private readonly searching: SearchService) {}

  @Get()
  search(@Query({ schema: querySchema }) { q, limit }: z.infer<typeof querySchema>) {
    return this.searching.search(q, limit);
  }
}
