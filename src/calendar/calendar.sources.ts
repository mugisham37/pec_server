import { Global, Injectable, Logger, Module } from '@nestjs/common';
import type { SessionUser } from '../shared/auth/session-user.js';
import type { CalendarItem } from './ics.js';

/**
 * A business plugs dated things into the calendar without editing it: register in `onModuleInit`.
 * Called in the company context; return only what `user` may see, between `from` (inclusive) and `to`.
 */
export interface CalendarSource {
  readonly key: string;
  items(user: SessionUser, from: Date, to: Date): Promise<CalendarItem[]>;
}

@Injectable()
export class CalendarSources {
  private readonly sources = new Map<string, CalendarSource>();

  register(source: CalendarSource) {
    this.sources.set(source.key, source);
  }

  /** One failing source must not blank the calendar. */
  async items(user: SessionUser, from: Date, to: Date): Promise<CalendarItem[]> {
    const results = await Promise.allSettled([...this.sources.values()].map(async (s) => s.items(user, from, to)));
    for (const r of results) if (r.status === 'rejected') new Logger('Calendar').error(r.reason);
    return results.flatMap((r) => (r.status === 'fulfilled' ? r.value : []));
  }
}

@Global()
@Module({ providers: [CalendarSources], exports: [CalendarSources] })
export class CalendarSourcesModule {}
