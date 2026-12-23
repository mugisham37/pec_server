import { Body, Controller, HttpCode, Post } from '@nestjs/common';
import type { z } from 'zod';
import { CurrentUser, SignedIn } from '../shared/auth/decorators.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { NotificationsService } from './notifications.service.js';
import { doneSchema, snoozeSchema } from './records.schemas.js';

/** The inbox list and read/unread live in identity's MeController. */
@Controller('me/notifications')
export class NotificationsController {
  constructor(private readonly notifications: NotificationsService) {}

  @Post('snooze')
  @HttpCode(200)
  @SignedIn()
  snooze(@CurrentUser() me: SessionUser, @Body({ schema: snoozeSchema }) body: z.output<typeof snoozeSchema>) {
    return this.notifications.snooze(me.userId, body.ids, body.until);
  }

  @Post('done')
  @HttpCode(200)
  @SignedIn()
  done(@CurrentUser() me: SessionUser, @Body({ schema: doneSchema }) body: z.output<typeof doneSchema>) {
    return this.notifications.setDone(me.userId, body.ids, body.done);
  }
}
