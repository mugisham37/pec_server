import { Injectable } from '@nestjs/common';
import { and, eq, inArray, sql } from 'drizzle-orm';
import { notifications } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';

/** Personal inbox state: not audited, like read/unread. */
@Injectable()
export class NotificationsService {
  constructor(
    private readonly tx: TxService,
    private readonly clock: Clock,
  ) {}

  /** `until` omitted brings them back. */
  snooze(userId: string, ids: string[], until?: string) {
    return this.change(userId, ids, { snoozedUntil: until ? new Date(until) : null });
  }

  /** Done also marks read. */
  setDone(userId: string, ids: string[], done: boolean) {
    const at = this.clock.now();
    return this.change(userId, ids, done ? { doneAt: at, readAt: sql`coalesce(${notifications.readAt}, ${at.toISOString()}::timestamptz)` } : { doneAt: null });
  }

  private change(userId: string, ids: string[], set: Record<string, unknown>) {
    const unique = [...new Set(ids)];
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .update(notifications)
        .set(set)
        .where(and(eq(notifications.userId, userId), inArray(notifications.id, unique)))
        .returning({ id: notifications.id });
      // Throwing rolls the whole change back.
      if (rows.length !== unique.length) throw new AppError('forbidden', 'You can only change your own notifications.');
      return { ids: unique };
    });
  }
}
