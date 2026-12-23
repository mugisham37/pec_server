import { Injectable } from '@nestjs/common';

/**
 * Typed domain events. Other modules add theirs by declaration merging:
 * `declare module '../shared/outbox/events.js' { interface DomainEventMap { 'order.paid': { orderId: string } } }`
 * Payloads are JSON: money arrives as a digit string.
 */
export interface DomainEventMap {
  'notification.created': { userId: string; title: string; body: string; href: string; email: boolean; sms: boolean };
}
export type DomainEventType = keyof DomainEventMap;
export type DomainEvent<T extends DomainEventType = DomainEventType> = {
  [K in DomainEventType]: { type: K; payload: DomainEventMap[K]; key?: string; availableAt?: Date };
}[T];
export type DomainEventHandler<T extends DomainEventType> = (payload: DomainEventMap[T], meta: { id: string }) => unknown;

/** Register in `onModuleInit`. Handlers run in the worker, inside the event's CompanyContext, at least once. */
@Injectable()
export class DomainEventHandlers {
  private readonly handlers = new Map<string, Map<string, DomainEventHandler<never>>>();

  on<T extends DomainEventType>(type: T, name: string, handler: DomainEventHandler<T>) {
    const named = this.handlers.get(type) ?? new Map<string, DomainEventHandler<never>>();
    if (named.has(name)) throw new Error(`Duplicate handler ${name} for ${type}`);
    this.handlers.set(type, named.set(name, handler));
  }
  names(type: string): string[] {
    return [...(this.handlers.get(type)?.keys() ?? [])];
  }
  get(type: string, name: string) {
    return this.handlers.get(type)?.get(name) as ((payload: unknown, meta: { id: string }) => unknown) | undefined;
  }
}
