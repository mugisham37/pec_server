import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { TxService } from '../database/tx.service.js';
import { grantFor, type Action } from '../domain/permissions.js';
import { loadActor, type Actor } from '../shared/approvals/actor.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { SearchService } from '../shared/search/search.service.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { DocumentsRepository, type DocumentRow, type Visibility } from './documents.repository.js';
import { DEFAULT_TAGS, deleteBlock, FOLDER_LABEL, uniqueName, type DocFolder } from './documents.rules.js';
import type { documentsQuery, uploadSchema } from './records.schemas.js';

const SEES_CONFIDENTIAL = ['ceo', 'finance-manager', 'system-admin'];

export function visibilityOf(me: Pick<Actor, 'id' | 'role' | 'department' | 'grants'>): Visibility {
  const { level } = grantFor(me, 'documents', me.grants);
  if (level === 'none') throw new AppError('forbidden', "You can't see documents.");
  return {
    userId: me.id,
    level: level === 'own' || level === 'department' ? level : 'all',
    department: me.department,
    seesConfidential: SEES_CONFIDENTIAL.includes(me.role),
  };
}

type Link = { entityType: string; entityId: string };

@Injectable()
export class DocumentsService {
  constructor(
    private readonly tx: TxService,
    private readonly repo: DocumentsRepository,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly searching: SearchService,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
  ) {}

  presign(file: { mime: string; sizeBytes: number }) {
    return this.storage.presignUpload(file);
  }

  list(me: SessionUser, query: z.output<typeof documentsQuery>) {
    return this.tx.withTx(async (tx) => {
      const today = this.clock.today();
      const page = await this.repo.list(tx, await this.visibility(tx, me), query, today, query.limit, query.sort, query.cursor);
      const ids = page.items.map((d) => d.id);
      const links = await this.repo.links(tx, ids);
      const labels = await this.repo.linkLabels(tx, links);
      const extras = await this.repo.extras(tx, ids, today);
      return {
        ...page,
        items: page.items.map((d) => {
          const link = links.find((l) => l.documentId === d.id);
          const x = extras.find((e) => e.id === d.id);
          return { ...view(d, link), uploaderName: x?.uploaderName ?? null, department: x?.department ?? null, expiring: !!x?.expiring, linkInfo: (link && labels.get(link.entityId)) ?? null };
        }),
      };
    });
  }

  get(me: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const [{ doc }] = await this.load(tx, me, [id]);
      const [link] = await this.repo.links(tx, [id]);
      return view(doc, link);
    });
  }

  async download(me: SessionUser, id: string) {
    const doc = await this.tx.withTx(async (tx) => (await this.load(tx, me, [id]))[0].doc);
    return { url: await this.storage.presignDownload(doc.storageKey, doc.name) };
  }

  async missing(me: SessionUser) {
    const { paid, returns, active } = await this.tx.withTx(async (tx) => {
      // Lists records of other modules, so only company-wide readers get it.
      if ((await this.visibility(tx, me)).level !== 'all') return { paid: [], returns: [], active: [] };
      return this.repo.missing(tx);
    });
    return {
      items: [
        ...paid.map((r) => ({ key: `req-${r.id}`, label: `Receipts for ${r.ref}`, detail: r.title, folder: 'receipts', link: { entityType: 'requisition', entityId: r.id }, href: `/requisitions/${r.ref}` })),
        ...returns.map((t) => ({ key: `tax-${t.id}`, label: `RRA acknowledgement · ${t.type.toUpperCase()} ${t.period}`, detail: t.acknowledgement ?? 'Filed return', folder: 'tax', link: { entityType: 'tax-return', entityId: t.id }, href: '/taxes' })),
        ...active.map((c) => ({ key: `ctr-${c.id}`, label: `Signed copy · ${c.ref}`, detail: c.title, folder: 'contracts', link: { entityType: 'contract', entityId: c.id }, href: `/contracts/${c.ref}` })),
      ],
    };
  }

  async upload(me: SessionUser, input: z.output<typeof uploadSchema>) {
    const { uploadKey, name, tags, folder, ...meta } = input;
    const upload = await this.storage.verifyUpload(uploadKey);
    return this.tx.withTx(async (tx) => {
      const fallback = DEFAULT_TAGS[folder];
      const doc = await this.storage.createDocument(tx, upload, {
        ...meta,
        folder,
        name: uniqueName(name, await this.repo.namesIn(tx, folder)),
        tags: tags ?? (fallback ? [fallback] : []),
      });
      await this.audit.record({ action: 'create', entity: 'document', entityId: doc.id, entityRef: doc.name, summary: `Uploaded ${doc.name} to ${FOLDER_LABEL[folder]}` });
      await this.index(tx, me, doc);
      return view(doc, meta.link);
    });
  }

  /** New file for the same record; the previous key stays in the audit trail. */
  async replace(me: SessionUser, id: string, uploadKey: string, ifMatch?: number) {
    const upload = await this.storage.verifyUpload(uploadKey);
    return this.tx.withTx(async (tx) => {
      const [{ doc }] = await this.load(tx, me, [id], 'edit');
      if (doc.locked) throw new AppError('conflict', 'Signed copies are locked. Upload the amendment as a new file.');
      const next = await this.save(tx, doc, ifMatch, { ...upload, docVersion: doc.docVersion + 1, uploadedAt: this.clock.now(), uploaderId: me.userId });
      await this.audit.record({
        action: 'update',
        entity: 'document',
        entityId: id,
        entityRef: doc.name,
        summary: `Saved version v${next.docVersion}`,
        diff: { version: [doc.docVersion, next.docVersion], storageKey: [doc.storageKey, next.storageKey] },
      });
      return view(next);
    });
  }

  /** Returns the previous folders, so the client can undo by moving back. */
  move(me: SessionUser, ids: string[], folder: DocFolder) {
    return this.tx.withTx(async (tx) => {
      const rows = await this.load(tx, me, ids, 'edit');
      const taken = await this.repo.namesIn(tx, folder);
      for (const { doc } of rows) {
        if (doc.folder === folder) continue;
        const name = uniqueName(doc.name, taken);
        taken.push(name);
        const next = await this.save(tx, doc, undefined, { folder, name });
        await this.audit.record({ action: 'update', entity: 'document', entityId: doc.id, entityRef: name, summary: `Moved to ${FOLDER_LABEL[folder]}`, diff: { folder: [doc.folder, folder] } });
        await this.index(tx, me, next);
      }
      return { before: Object.fromEntries(rows.map(({ doc }) => [doc.id, doc.folder])) };
    });
  }

  /** Deletes what retention and locks allow; says why the rest were kept. */
  remove(me: SessionUser, ids: string[]) {
    return this.tx.withTx(async (tx) => {
      const rows = await this.load(tx, me, ids, 'delete');
      const removed: string[] = [];
      const names: Record<string, string> = {};
      const kept: { id: string; name: string; reason: string }[] = [];
      for (const { doc } of rows) {
        const reason = deleteBlock({ folder: doc.folder, locked: doc.locked, uploadedAt: doc.uploadedAt.toISOString() }, this.clock.today());
        if (reason) {
          kept.push({ id: doc.id, name: doc.name, reason });
          continue;
        }
        await this.save(tx, doc, undefined, { deletedAt: this.clock.now() });
        await this.searching.remove(tx, 'document', doc.id);
        await this.audit.record({ action: 'delete', entity: 'document', entityId: doc.id, entityRef: doc.name, summary: `Deleted ${doc.name}` });
        removed.push(doc.id);
        names[doc.id] = doc.name;
      }
      if (!removed.length) throw new AppError('conflict', `Can't delete: ${kept[0]?.reason ?? 'nothing selected.'}`);
      return { removed, names, kept };
    });
  }

  restore(me: SessionUser, ids: string[]) {
    return this.tx.withTx(async (tx) => {
      const rows = await this.load(tx, me, ids, 'delete', true);
      for (const { doc } of rows) {
        const next = await this.save(tx, doc, undefined, { deletedAt: null });
        await this.audit.record({ action: 'update', entity: 'document', entityId: doc.id, entityRef: doc.name, summary: `Restored ${doc.name}` });
        await this.index(tx, me, next);
      }
      return { restored: rows.map(({ doc }) => doc.id) };
    });
  }

  setLink(me: SessionUser, id: string, link: Link | null, ifMatch?: number) {
    return this.tx.withTx(async (tx) => {
      const [{ doc }] = await this.load(tx, me, [id], 'edit');
      const { companyId } = CompanyContext.require();
      const next = await this.save(tx, doc, ifMatch, {});
      await this.repo.setLink(tx, companyId, id, me.userId, link);
      await this.audit.record({ action: 'update', entity: 'document', entityId: id, entityRef: doc.name, summary: link ? `Linked to ${link.entityType}` : 'Removed link', after: { link } });
      return view(next, link ?? undefined);
    });
  }

  /** Internal link: the reader still has to sign in and be allowed to see the file. */
  shareLink(me: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const [{ doc }] = await this.load(tx, me, [id]);
      await this.audit.record({ action: 'export', entity: 'document', entityId: id, entityRef: doc.name, summary: 'Created a share link' });
      return { url: `${this.config.get('APP_ORIGIN', { infer: true })}/documents?file=${id}` };
    });
  }

  private async visibility(tx: Tx, me: SessionUser) {
    return visibilityOf(await loadActor(tx, me.userId));
  }

  /** All ids or 404, then the record-level permission check. */
  private async load(tx: Tx, me: SessionUser, ids: string[], action: Action = 'view', deleted = false) {
    const unique = [...new Set(ids)];
    const rows = await this.repo.find(tx, await this.visibility(tx, me), unique, deleted);
    if (rows.length !== unique.length) throw new AppError('not-found', 'File not found.');
    for (const r of rows) assertCan(me, 'documents', action, { ownerId: r.doc.uploaderId, department: (r.department ?? undefined) as never });
    return rows;
  }

  private async save(tx: Tx, doc: DocumentRow, ifMatch: number | undefined, set: Parameters<DocumentsRepository['update']>[3]) {
    const next = await this.repo.update(tx, doc.id, ifMatch ?? doc.version, set);
    if (!next) throw new AppError('conflict', 'This file changed meanwhile. Reload and try again.');
    return next;
  }

  /** Confidential files are left out of search: the index can't express who may see them. */
  private async index(tx: Tx, me: SessionUser, doc: DocumentRow) {
    if (doc.confidential) return;
    const [row] = await this.repo.find(tx, await this.visibility(tx, me), [doc.id]);
    await this.searching.index(tx, {
      entityType: 'document',
      entityId: doc.id,
      title: doc.name,
      body: (doc.tags ?? []).join(' '),
      href: `/documents?file=${doc.id}`,
      module: 'documents',
      departmentId: row?.department,
    });
  }
}

/** The storage key never leaves the server. */
const view = ({ storageKey: _, deletedAt: __, companyId: ___, ...d }: DocumentRow, link?: Link | null) => ({
  ...d,
  link: link ? { entityType: link.entityType, entityId: link.entityId } : null,
});
