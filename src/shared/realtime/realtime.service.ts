import { Inject, Injectable, type MessageEvent, type OnApplicationShutdown } from '@nestjs/common';
import type { Redis } from 'ioredis';
import { filter, interval, map, merge, Observable, Subject } from 'rxjs';
import { REDIS } from '../redis.module.js';

export type RealtimeMessage = { type: string; data: object };
const PREFIX = 'rt:';

@Injectable()
export class RealtimeService implements OnApplicationShutdown {
  private subscriber?: Redis;
  private readonly incoming = new Subject<{ channel: string; message: string }>();

  constructor(@Inject(REDIS) private readonly redis: Redis) {}

  /** `userId: null` reaches everyone in the company. */
  async publish(companyId: string, userId: string | null, message: RealtimeMessage) {
    await this.redis.publish(`${PREFIX}${companyId}:${userId ?? '*'}`, JSON.stringify(message));
  }

  /** shortcut: every instance receives every message and filters; subscribe per company if traffic grows. */
  stream(companyId: string, userId: string): Observable<MessageEvent> {
    this.subscribe();
    const mine = new Set([`${PREFIX}${companyId}:${userId}`, `${PREFIX}${companyId}:*`]);
    return merge(
      this.incoming.pipe(
        filter(({ channel }) => mine.has(channel)),
        map(({ message }) => {
          const { type, data } = JSON.parse(message) as RealtimeMessage;
          return { type, data };
        }),
      ),
      interval(25_000).pipe(map(() => ({ type: 'ping', data: '' }))),
    );
  }

  private subscribe() {
    if (this.subscriber) return;
    this.subscriber = this.redis.duplicate({ maxRetriesPerRequest: null });
    this.subscriber.on('pmessage', (_pattern, channel, message) => this.incoming.next({ channel, message }));
    void this.subscriber.psubscribe(`${PREFIX}*`);
  }

  onApplicationShutdown() {
    this.incoming.complete();
    this.subscriber?.disconnect();
  }
}
