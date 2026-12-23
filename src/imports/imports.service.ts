import { Injectable, Logger, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { eq } from 'drizzle-orm';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { users } from '../database/schema/index.js';
import { TxService } from '../database/tx.service.js';
import { checkRows, importable, importCounts } from '../domain/import-rules.js';
import { canImport, ImportType, UNDO_WINDOW_MS } from '../domain/import.js';
import { loadActor } from '../shared/approvals/actor.js';
import { AuditService } from '../shared/audit/audit.service.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { offsetOf, toPage, type PageQuery } from '../shared/pagination.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { Importers, type Created, type Previous } from './importers.js';
import { ImportsRepository, type Job } from './imports.repository.js';
import type { createImportSchema, updateImportSchema } from './imports.schemas.js';
import { mapRow, resolveMapping, type Mapping } from './mapping.js';
import { readTable } from './parse.js';

declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    'import.run': { jobId: string };
  }
}

/** Carries a preview result out of a transaction that must roll back. */
class Preview {
  constructor(readonly kept: Created[]) {}
}

@Injectable()
export class ImportsService implements OnModuleInit {
  private readonly logger = new Logger(ImportsService.name);

  constructor(
    private readonly tx: TxService,
    private readonly repo: ImportsRepository,
    private readonly importers: Importers,
    private readonly storage: StorageService,
    private readonly audit: AuditService,
    private readonly outbox: OutboxService,
    private readonly events: DomainEventHandlers,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    this.events.on('import.run', 'imports', ({ jobId }) => this.execute(jobId));
  }

  list(me: SessionUser, query: PageQuery) {
    const offset = offsetOf(query.cursor);
    return this.tx.withTx(async (tx) => {
      const types = await this.allowed(tx, me);
      const jobs = types.length ? await this.repo.list(tx, types, offset, query.limit + 1, query.sort) : [];
      const page = toPage(jobs, query.limit, () => offset + query.limit);
      return { ...page, items: page.items.map(view) };
    });
  }

  get(me: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const job = await this.load(tx, me, id);
      const [by] = await tx.select({ name: users.name }).from(users).where(eq(users.id, job.byId));
      return { ...view(job), byName: by?.name ?? null, records: await this.repo.records(tx, (job.created ?? []) as Created[]), rows: await this.repo.rows(tx, id) };
    });
  }

  /** Lookups for the browser-side row check. People are left out: their keys hold phone and ID numbers. */
  context(me: SessionUser, type: ImportType) {
    return this.tx.withTx(async (tx) => {
      await this.assertCanImport(tx, me, type);
      return { ...(await this.repo.context(tx, type, this.clock.today(), this.config.get('PII_KEY', { infer: true }))), people: [] };
    });
  }

  /** Reads the file (or takes the rows), matches headers to fields. Nothing is created yet. */
  async create(me: SessionUser, input: z.output<typeof createImportSchema>) {
    const upload = input.uploadKey ? await this.storage.verifyUpload(input.uploadKey) : undefined;
    const table = upload
      ? await readTable(await this.storage.read(upload.storageKey), upload.mime)
      : { headers: [...new Set(input.rows!.flatMap(Object.keys))], rows: input.rows! };
    const mapping = resolveMapping(input.type, table.headers, input.mapping);
    return this.tx.withTx(async (tx) => {
      await this.assertCanImport(tx, me, input.type);
      const { companyId } = CompanyContext.require();
      const job = await this.repo.insert(
        tx,
        { companyId, createdBy: me.userId, byId: me.userId, type: input.type, fileName: input.fileName, storageKey: upload?.storageKey, rowCount: table.rows.length, headers: table.headers, mapping },
        table.rows,
      );
      await this.audit.record({ action: 'create', entity: 'import', entityId: job.id, entityRef: job.fileName, summary: `Uploaded ${job.fileName} for import` });
      return view(job);
    });
  }

  update(me: SessionUser, id: string, input: z.output<typeof updateImportSchema>) {
    return this.tx.withTx(async (tx) => {
      const job = await this.editable(tx, me, id);
      const mapping = input.mapping ? resolveMapping(job.type, job.headers as string[], input.mapping) : (job.mapping as Mapping);
      if (input.fixes?.length) {
        const rows = new Map((await this.repo.rows(tx, id)).map((r) => [r.row, r.data as Record<string, string>]));
        for (const fix of input.fixes) {
          const data = rows.get(fix.row);
          if (!data) throw new AppError('invalid', `Row ${fix.row} is not in the file.`);
          await this.repo.setRow(tx, id, fix.row, { data: { ...data, ...fix.data }, issues: null });
        }
      }
      const next = await this.repo.update(tx, id, { mapping, status: 'mapping', error: null });
      await this.audit.record({ action: 'update', entity: 'import', entityId: id, entityRef: job.fileName, summary: `Changed the import of ${job.fileName}` });
      return view(next);
    });
  }

  check(me: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const job = await this.editable(tx, me, id);
      const { checked } = await this.checkJob(tx, job);
      for (const r of checked) {
        await this.repo.setRow(tx, id, r.row, { issues: { status: r.status, message: r.message, fields: r.issues, duplicateOf: r.duplicateOf } });
      }
      const next = await this.repo.update(tx, id, { status: 'checked' });
      return { ...view(next), counts: importCounts(checked), rows: checked };
    });
  }

  /** Queues the job; the worker creates the records. Poll GET /imports/:id. */
  run(me: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const job = await this.editable(tx, me, id);
      const next = await this.repo.update(tx, id, { status: 'running', error: null });
      await this.outbox.enqueue(tx, { type: 'import.run', payload: { jobId: job.id } });
      return view(next);
    });
  }

  undo(me: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const job = await this.undoable(tx, me, id);
      const kept = await this.importers.undo(tx, job.created as Created[], (job.previous ?? {}) as Previous);
      const next = await this.repo.update(tx, id, { status: 'undone', undoneAt: this.clock.now(), kept });
      const suffix = kept.length ? ` (kept ${kept.length} changed records)` : '';
      await this.audit.record({ action: 'delete', entity: 'import', entityId: id, entityRef: job.fileName, summary: `Undid import of ${job.fileName}${suffix}` });
      return view(next);
    });
  }

  /** Does the undo and rolls it back, so the counts are exactly what undo would do. */
  async undoPreview(me: SessionUser, id: string) {
    try {
      await this.tx.withTx(async (tx) => {
        const job = await this.undoable(tx, me, id);
        const created = job.created as Created[];
        const kept = await this.importers.undo(tx, created, (job.previous ?? {}) as Previous);
        throw new Preview(kept);
      });
    } catch (error) {
      if (!(error instanceof Preview)) throw error;
      const job = await this.tx.withTx((tx) => this.load(tx, me, id));
      return { kept: error.kept.length, removable: (job.created as Created[]).length - error.kept.length };
    }
    throw new AppError('conflict', 'Could not preview the undo.');
  }

  /** Worker side. One transaction: all rows or none; redelivery finds the job no longer running. */
  async execute(jobId: string) {
    try {
      await this.tx.withTx(async (tx) => {
        const job = await this.repo.find(tx, jobId, true);
        if (!job || job.status !== 'running') return;
        const { checked, context } = await this.checkJob(tx, job);
        const ok = importable(checked).map((r) => r.clean);
        const { companyId } = CompanyContext.require();
        const { created, previous } = await this.importers.create(tx, job.type, ok, {
          companyId,
          userId: job.byId,
          jobId,
          fileName: job.fileName,
          today: context.today,
          context,
        });
        const results = { created: ok.length, updated: 0, skipped: job.rowCount - ok.length, errors: importCounts(checked).errors };
        await this.repo.update(tx, jobId, { status: 'done', results, created, previous, undoUntil: new Date(this.clock.now().getTime() + UNDO_WINDOW_MS) });
        await this.audit.record({ action: 'import', entity: 'import', entityId: jobId, entityRef: job.fileName, summary: `Imported ${ok.length} ${job.type} from ${job.fileName}` });
      });
    } catch (error) {
      // No automatic retry: the transaction rolled back, the user can run the job again.
      this.logger.error(`Import ${jobId} failed`, error instanceof Error ? error.stack : String(error));
      const message = error instanceof AppError ? error.message : 'The import failed. Check the file and try again.';
      await this.tx.withTx((tx) => this.repo.update(tx, jobId, { status: 'failed', error: message }));
    }
  }

  private async checkJob(tx: Tx, job: Job) {
    const context = await this.repo.context(tx, job.type, this.clock.today(), this.config.get('PII_KEY', { infer: true }));
    const mapping = job.mapping as Mapping;
    const rows = (await this.repo.rows(tx, job.id)).map((r) => mapRow(r.data as Record<string, string>, mapping));
    return { context, checked: checkRows(job.type, rows, context) };
  }

  private async allowed(tx: Tx, me: SessionUser) {
    const actor = await loadActor(tx, me.userId);
    return ImportType.options.filter((t) => canImport(actor, t, this.clock.today(), actor.grants));
  }

  private async assertCanImport(tx: Tx, me: SessionUser, type: ImportType) {
    if (!(await this.allowed(tx, me)).includes(type)) throw new AppError('forbidden', "You don't have access to import this.");
  }

  private async load(tx: Tx, me: SessionUser, id: string, lock = false) {
    const job = await this.repo.find(tx, id, lock);
    if (!job) throw new AppError('not-found', 'Import not found.');
    await this.assertCanImport(tx, me, job.type);
    return job;
  }

  private async editable(tx: Tx, me: SessionUser, id: string) {
    const job = await this.load(tx, me, id, true);
    if (!['mapping', 'checked', 'failed'].includes(job.status)) throw new AppError('conflict', `This import is already ${job.status}.`);
    return job;
  }

  private async undoable(tx: Tx, me: SessionUser, id: string) {
    const job = await this.load(tx, me, id, true);
    if (job.status === 'undone') throw new AppError('conflict', 'This import was already undone.');
    if (job.status !== 'done' || !job.undoUntil) throw new AppError('conflict', 'This import has not finished.');
    if (this.clock.now() > job.undoUntil) throw new AppError('conflict', 'Undo is only possible for 24 hours after an import.');
    return job;
  }
}

/** Storage key and account snapshots stay server-side. */
const view = ({ storageKey: _, previous: __, companyId: ___, ...job }: Job) => job;
