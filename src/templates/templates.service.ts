import { createHash } from 'node:crypto';
import { Injectable } from '@nestjs/common';
import { and, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import { documents } from '../database/schema/records.js';
import { documentTemplates } from '../database/schema/templates.js';
import { TxService } from '../database/tx.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { decodeCursor, toPage } from '../shared/pagination.js';
import { PdfService } from '../shared/pdf/pdf.service.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { FOLDER_OF, missingVariables, renderHtml } from './templates.rules.js';
import type * as s from './templates.schemas.js';

export const sha256Of = (bytes: Uint8Array) => createHash('sha256').update(bytes).digest('hex');

@Injectable()
export class TemplatesService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly storage: StorageService,
    private readonly pdf: PdfService,
  ) {}

  list(q: z.output<typeof s.templatesQuery>) {
    const before = q.cursor ? decodeCursor(q.cursor, z.uuid()) : undefined;
    return this.tx.withTx(async (tx) =>
      toPage(
        await tx
          .select()
          .from(documentTemplates)
          .where(and(q.kind ? eq(documentTemplates.kind, q.kind) : undefined, before ? lt(documentTemplates.id, before) : undefined))
          .orderBy(desc(documentTemplates.id))
          .limit(q.limit + 1),
        q.limit,
        (t) => t.id,
      ),
    );
  }

  get(id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(documentTemplates).where(eq(documentTemplates.id, id));
      if (!row) throw new AppError('not-found', 'Template not found.');
      return row;
    });
  }

  create(user: SessionUser, body: z.output<typeof s.templateSchema>) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.insert(documentTemplates).values({ ...body, companyId: CompanyContext.require().companyId, createdBy: user.userId }).returning();
      await this.audit.record({ action: 'create', entity: 'document-template', entityId: row!.id, entityRef: row!.name, module: 'admin' });
      return row!;
    });
  }

  update(id: string, patch: z.output<typeof s.templatePatchSchema>, ifMatch: number | undefined) {
    return this.tx.withTx(async (tx) => {
      const before = await this.get(id);
      if (ifMatch !== undefined && ifMatch !== before.version) throw new AppError('conflict', 'This template changed meanwhile. Reload and try again.');
      const [row] = await tx
        .update(documentTemplates)
        .set({ ...patch, version: before.version + 1 })
        .where(and(eq(documentTemplates.id, id), eq(documentTemplates.version, before.version)))
        .returning();
      if (!row) throw new AppError('conflict', 'This template changed meanwhile. Reload and try again.');
      await this.audit.record({ action: 'update', entity: 'document-template', entityId: id, entityRef: row.name, module: 'admin', before, after: row });
      return row;
    });
  }

  remove(id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.delete(documentTemplates).where(eq(documentTemplates.id, id)).returning();
      if (!row) throw new AppError('not-found', 'Template not found.');
      await this.audit.record({ action: 'delete', entity: 'document-template', entityId: id, entityRef: row.name, module: 'admin' });
    });
  }

  /** Renders, stores the file and writes the documents record. Also for other modules. */
  async render(templateId: string, input: z.output<typeof s.renderSchema>) {
    const template = await this.get(templateId);
    if (!template.active) throw new AppError('conflict', 'This template is switched off.');
    const missing = missingVariables(template.variables, input.data);
    if (missing.length) throw new AppError('invalid', `Missing: ${missing.join(', ')}.`, missing.map((field) => ({ field, message: 'Required' })));
    // Unique per folder, and the same template is rendered again and again.
    const name = `${input.name ?? template.name} ${uuidv7().slice(-6)}.html`;
    const upload = await this.storage.put(Buffer.from(renderHtml(name, template.body, input.data)), 'text/html');
    return this.tx.withTx(async (tx) => {
      const document = await this.storage.createDocument(tx, upload, { name, folder: input.folder ?? FOLDER_OF[template.kind]!, tags: [template.kind], link: input.link });
      await this.audit.record({ action: 'create', entity: 'document', entityId: document!.id, entityRef: name, summary: `Generated ${name} from ${template.name}` });
      await this.pdf.queue(tx, document!.id);
      const { storageKey: _, companyId: __, deletedAt: ___, ...view } = document!;
      return view as Omit<typeof documents.$inferSelect, 'storageKey' | 'companyId' | 'deletedAt'>;
    });
  }
}
