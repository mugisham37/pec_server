import { Injectable } from '@nestjs/common';
import { Outbox } from '@nestjs/outbox';
import type { Tx } from '../../database/database.module.js';
import { CompanyContext } from '../tenancy.js';
import type { DomainEvent } from './events.js';

@Injectable()
export class OutboxService {
  constructor(private readonly outbox: Outbox) {}

  /** Commits or rolls back with `tx`; the worker delivers it afterwards. */
  async enqueue(tx: Tx, event: DomainEvent): Promise<void> {
    const { companyId, userId } = CompanyContext.require();
    await this.outbox.add(tx, {
      topic: event.type,
      payload: event.payload,
      headers: { companyId, ...(userId && { userId }) },
      key: event.key,
      availableAt: event.availableAt,
    });
  }
}
