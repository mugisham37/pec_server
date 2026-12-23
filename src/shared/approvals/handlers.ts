import { Injectable } from '@nestjs/common';
import type { Tx } from '../../database/database.module.js';
import type { ApprovalSubject } from '../../domain/operations.js';
import { AppError } from '../errors.js';

/** The owning module applies the decision to its record, in the deciding transaction. `by` is a user id. */
export interface ApprovalSubjectHandler {
  readonly type: ApprovalSubject;
  onApproved(tx: Tx, subjectId: string, by: string): Promise<void>;
  onRejected(tx: Tx, subjectId: string, by: string, reason: string): Promise<void>;
  /** "Send back for changes"; without it `onRejected` is used. */
  onChangesRequested?(tx: Tx, subjectId: string, by: string, reason: string): Promise<void>;
  /** Reverts a just-made final decision; without it a final decision can't be undone. */
  onUndone?(tx: Tx, subjectId: string): Promise<void>;
}

/** Register in `onModuleInit`: `registry.register(this)`. */
@Injectable()
export class ApprovalHandlerRegistry {
  private readonly handlers = new Map<ApprovalSubject, ApprovalSubjectHandler[]>();

  /** Several modules may own one type (ticket and shop refunds): each handler ignores ids that are not its own. */
  register(handler: ApprovalSubjectHandler) {
    const list = this.handlers.get(handler.type) ?? [];
    this.handlers.set(handler.type, [...list, handler]);
  }

  /** Throws rather than record an approval that nothing would apply. */
  get(type: ApprovalSubject): ApprovalSubjectHandler {
    const list = this.handlers.get(type);
    if (!list) throw new AppError('conflict', `${type} approvals are not available yet.`);
    if (list.length === 1) return list[0];
    return {
      type,
      onApproved: async (tx, id, by) => {
        for (const h of list) await h.onApproved(tx, id, by);
      },
      onRejected: async (tx, id, by, reason) => {
        for (const h of list) await h.onRejected(tx, id, by, reason);
      },
      onChangesRequested: async (tx, id, by, reason) => {
        for (const h of list) await (h.onChangesRequested ? h.onChangesRequested(tx, id, by, reason) : h.onRejected(tx, id, by, reason));
      },
    };
  }
}
