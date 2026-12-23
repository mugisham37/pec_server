import { Controller, Get, Header, Query } from '@nestjs/common';
import type { z } from 'zod';
import { Public } from '../shared/auth/decorators.js';
import { AnnouncementsService } from './announcements.service.js';
import { announcementQuery } from './platform.schemas.js';

/** Banners for the console, site and account. */
@Public()
@Controller('api/public/v1/announcements')
export class PublicAnnouncementsController {
  constructor(private readonly announcements: AnnouncementsService) {}

  @Get()
  @Header('cache-control', 'public, max-age=30')
  current(@Query({ schema: announcementQuery }) { surface }: z.output<typeof announcementQuery>) {
    return this.announcements.current(surface);
  }
}
