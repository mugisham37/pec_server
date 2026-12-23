import { Injectable } from '@nestjs/common';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, arrayContains, desc, eq, gt, isNull, lte, or } from 'drizzle-orm';
import type { z } from 'zod';
import type { Database } from '../database/database.module.js';
import { announcements } from '../database/schema/platform.js';
import { CacheBus } from '../shared/cache-bus.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { PlatformAuditService } from '../shared/platform-audit.js';
import { TtlCache } from '../shared/ttl-cache.js';
import type { announcementSchema } from './platform.schemas.js';

export const SURFACES = ['console', 'site', 'account'] as const;
export type Surface = (typeof SURFACES)[number];
const view = { id: announcements.id, message: announcements.message, level: announcements.level, surfaces: announcements.surfaces, startsAt: announcements.startsAt, endsAt: announcements.endsAt };

@Injectable()
export class AnnouncementsService {
  private readonly cache = new TtlCache<{ id: string; message: string; level: string }[]>(30_000);

  constructor(
    @InjectDrizzle() private readonly db: Database,
    private readonly clock: Clock,
    private readonly audit: PlatformAuditService,
    private readonly bus: CacheBus,
  ) {
    bus.on(() => this.cache.clear());
  }

  /** Current and scheduled ones, for the platform console. */
  list() {
    return this.db
      .select(view)
      .from(announcements)
      .where(and(isNull(announcements.removedAt), or(isNull(announcements.endsAt), gt(announcements.endsAt, this.clock.now()))))
      .orderBy(desc(announcements.startsAt))
      .limit(100);
  }

  /** What is showing now on one surface; public, so only id, message and level. */
  current(surface: Surface) {
    return this.cache.get(surface, () =>
      this.db
        .select({ id: announcements.id, message: announcements.message, level: announcements.level })
        .from(announcements)
        .where(and(isNull(announcements.removedAt), lte(announcements.startsAt, this.clock.now()), or(isNull(announcements.endsAt), gt(announcements.endsAt, this.clock.now())), arrayContains(announcements.surfaces, [surface])))
        .orderBy(desc(announcements.startsAt))
        .limit(3),
    );
  }

  async create(actorId: string, input: z.output<typeof announcementSchema>) {
    const [row] = await this.db
      .insert(announcements)
      .values({ ...input, createdBy: actorId })
      .returning(view);
    await this.bus.bust();
    await this.audit.record({ actorId, action: 'create', entity: 'announcement', entityId: row!.id, summary: `Announced: ${input.message.slice(0, 120)}` });
    return row!;
  }

  async remove(actorId: string, id: string) {
    const rows = await this.db.update(announcements).set({ removedAt: this.clock.now() }).where(and(eq(announcements.id, id), isNull(announcements.removedAt))).returning({ id: announcements.id });
    if (!rows.length) throw new AppError('not-found', 'Announcement not found.');
    await this.bus.bust();
    await this.audit.record({ actorId, action: 'delete', entity: 'announcement', entityId: id, summary: 'Removed an announcement' });
  }
}
