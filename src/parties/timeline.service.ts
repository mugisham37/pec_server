import { Injectable } from '@nestjs/common';
import { and, desc, eq, inArray, or } from 'drizzle-orm';
import { messages } from '../database/schema/comms.js';
import { parties } from '../database/schema/parties.js';
import { paymentIntents } from '../database/schema/payments.js';
import { auditEvents, documentLinks, documents } from '../database/schema/records.js';
import { signatures } from '../database/schema/templates.js';
import { supportTickets, workItems } from '../database/schema/work.js';
import { TxService } from '../database/tx.service.js';
import type { Module } from '../domain/permissions.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { newestFirst, type TimelineItem } from './timeline.js';

const may = (user: SessionUser, module: Module) => {
  try {
    assertCan(user, module, 'view');
    return true;
  } catch {
    return false;
  }
};
// shortcut: the latest 100 of each source, merged; keyset across sources if a party outgrows it.
const EACH = 100;

/** Everything that happened with one person (plan §6.4). Message bodies stay out: they hold links and codes. */
@Injectable()
export class TimelineService {
  constructor(private readonly tx: TxService) {}

  get(user: SessionUser, partyId: string) {
    return this.tx.withTx(async (tx) => {
      const [p] = await tx.select({ id: parties.id }).from(parties).where(eq(parties.id, partyId));
      if (!p) throw new AppError('not-found', 'Person not found.');
      const items: TimelineItem[] = [];

      for (const m of await tx.select().from(messages).where(eq(messages.partyId, partyId)).orderBy(desc(messages.id)).limit(EACH))
        items.push({ id: m.id, kind: 'message', at: m.createdAt, title: m.subject || m.eventKey, detail: `${m.channel} · ${m.status}` });

      if (may(user, 'transactions'))
        for (const i of await tx.select().from(paymentIntents).where(eq(paymentIntents.partyId, partyId)).orderBy(desc(paymentIntents.id)).limit(EACH))
          items.push({ id: i.id, kind: 'payment', at: i.succeededAt ?? i.createdAt, title: i.metadata.label ?? i.purpose, detail: `${i.direction === 'in' ? 'Received' : 'Paid'} ${i.amount.toLocaleString('en-US')} RWF · ${i.status}` });

      if (may(user, 'documents')) {
        const files = await tx
          .select({ id: documents.id, name: documents.name, at: documents.createdAt })
          .from(documentLinks)
          .innerJoin(documents, eq(documents.id, documentLinks.documentId))
          .where(and(eq(documentLinks.entityType, 'party'), eq(documentLinks.entityId, partyId)))
          .limit(EACH);
        for (const d of files) items.push({ id: d.id, kind: 'document', at: d.at, title: d.name });
        const signed = await tx
          .select({ id: signatures.id, name: documents.name, createdAt: signatures.createdAt, signedAt: signatures.signedAt })
          .from(signatures)
          .innerJoin(documents, eq(documents.id, signatures.documentId))
          .where(eq(signatures.signerPartyId, partyId))
          .limit(EACH);
        for (const s of signed) items.push({ id: s.id, kind: 'signature', at: s.signedAt ?? s.createdAt, title: s.name, detail: s.signedAt ? 'Signed' : 'Waiting for signature' });
      }

      const work = await tx
        .select({ id: workItems.id, title: workItems.title, status: workItems.status, at: workItems.createdAt })
        .from(workItems)
        .leftJoin(supportTickets, eq(supportTickets.workItemId, workItems.id))
        .where(or(eq(workItems.assigneePartyId, partyId), eq(supportTickets.partyId, partyId)))
        .orderBy(desc(workItems.id))
        .limit(EACH);
      for (const w of work) items.push({ id: w.id, kind: 'work', at: w.at, title: w.title, detail: w.status });

      const audit = await tx
        .select({ id: auditEvents.id, at: auditEvents.createdAt, summary: auditEvents.summary, action: auditEvents.action })
        .from(auditEvents)
        .where(and(inArray(auditEvents.entityType, ['party']), eq(auditEvents.entityId, partyId)))
        .orderBy(desc(auditEvents.id))
        .limit(EACH);
      for (const a of audit) items.push({ id: a.id, kind: 'audit', at: a.at, title: a.summary, detail: a.action });

      return { items: newestFirst(items) };
    });
  }
}
