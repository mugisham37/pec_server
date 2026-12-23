import { Injectable } from '@nestjs/common';
import { and, eq, gte, lte } from 'drizzle-orm';
import { delegations } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';

/** For the approvals engine: combine with `checkOnBehalf` from domain/delegation.js. */
@Injectable()
export class DelegationsService {
  constructor(private readonly tx: TxService) {}

  /** Delegations in force on `date`, to `userId` (as stand-in) or from them. */
  active(userId: string, date: string, side: 'to' | 'from' = 'to') {
    const column = side === 'to' ? delegations.toId : delegations.fromId;
    return this.tx.withTx((tx) =>
      tx
        .select({ fromId: delegations.fromId, toId: delegations.toId, start: delegations.start, end: delegations.end })
        .from(delegations)
        .where(and(eq(column, userId), lte(delegations.start, date), gte(delegations.end, date))),
    );
  }
}
