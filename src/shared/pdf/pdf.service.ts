import { Injectable, type OnModuleInit } from '@nestjs/common';
import { and, eq, isNull } from 'drizzle-orm';
import { documents } from '../../database/schema/records.js';
import { TxService } from '../../database/tx.service.js';
import { DomainEventHandlers } from '../outbox/events.js';
import { OutboxService } from '../outbox/outbox.service.js';
import type { Tx } from '../../database/database.module.js';
import { StorageService } from '../storage/storage.service.js';
import { htmlToPdf } from './html-to-pdf.js';

declare module '../outbox/events.js' {
  interface DomainEventMap {
    'pdf.render': { documentId: string };
  }
}

/** Generated documents are saved as HTML with the business write; the worker then turns them into PDFs. */
@Injectable()
export class PdfService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly storage: StorageService,
    private readonly outbox: OutboxService,
    private readonly handlers: DomainEventHandlers,
  ) {}

  onModuleInit() {
    this.handlers.on('pdf.render', 'pdf-render', ({ documentId }) => this.convert(documentId));
  }

  /** Call inside the transaction that created the HTML document. */
  queue(tx: Tx, documentId: string) {
    return this.outbox.enqueue(tx, { type: 'pdf.render', payload: { documentId } });
  }

  /** Safe to repeat: a document that is no longer HTML is left alone. */
  async convert(documentId: string) {
    const find = and(eq(documents.id, documentId), eq(documents.mime, 'text/html'), isNull(documents.deletedAt));
    const [doc] = await this.tx.withTx((tx) => tx.select().from(documents).where(find));
    if (!doc) return;
    const pdf = await htmlToPdf((await this.storage.read(doc.storageKey)).toString());
    const upload = await this.storage.put(pdf, 'application/pdf');
    await this.tx.withTx((tx) => tx.update(documents).set({ ...upload, name: doc.name.replace(/\.html$/, '.pdf') }).where(find));
  }
}
