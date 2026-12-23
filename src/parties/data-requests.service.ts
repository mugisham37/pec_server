import { Injectable, type OnModuleInit } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, desc, eq, getTableColumns, inArray } from 'drizzle-orm';
import type { Env } from '../config/env.js';
import { dataRequests, parties } from '../database/schema/parties.js';
import { TxService } from '../database/tx.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { decrypt, encrypt } from '../shared/auth/secrets.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { DomainEventHandlers } from '../shared/outbox/events.js';
import { OutboxService } from '../shared/outbox/outbox.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { AccountContext, partyScope } from './account/account.context.js';
import { PartyRecordsService } from './parties.service.js';

declare module '../shared/outbox/events.js' {
  interface DomainEventMap {
    'data-request.run': { requestId: string };
  }
}

type Kind = (typeof dataRequests.$inferInsert)['kind'];
const { resultEnc: _r, companyId: _c, ...columns } = getTableColumns(dataRequests);
const OPEN = ['requested', 'approved'] as const;
const withUrl = <T extends { id: string; kind: string; status: string }>(r: T) => ({ ...r, url: r.kind === 'export' && r.status === 'done' ? `/api/account/v1/data-requests/${r.id}/download` : null });

/** Flow 36: the person (or staff for them) asks, a second person approves, a job does it. */
@Injectable()
export class DataRequestsService implements OnModuleInit {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly outbox: OutboxService,
    private readonly handlers: DomainEventHandlers,
    private readonly parties: PartyRecordsService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  onModuleInit() {
    this.handlers.on('data-request.run', 'data-request', ({ requestId }) => this.run(requestId));
  }

  private raise(partyId: string, kind: Kind, reason: string, createdBy?: string) {
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const [open] = await tx.select({ id: dataRequests.id }).from(dataRequests).where(and(eq(dataRequests.partyId, partyId), eq(dataRequests.kind, kind), inArray(dataRequests.status, [...OPEN])));
      if (open) throw new AppError('conflict', 'A request like this is already open.');
      const [row] = await tx.insert(dataRequests).values({ companyId, createdBy, partyId, kind, reason }).returning(columns);
      await this.audit.record({ action: 'create', entity: 'party', entityId: partyId, summary: `Data ${kind} requested`, module: 'parties', reason });
      return row!;
    });
  }

  raiseForParty(body: { kind: Kind; reason: string }) {
    return this.raise(AccountContext.require().partyId, body.kind, body.reason);
  }

  raiseByStaff(user: SessionUser, partyId: string, kind: Kind, reason: string) {
    return this.raise(partyId, kind, reason, user.userId);
  }

  listForParty() {
    return this.tx.withTx(async (tx) => ({ items: (await tx.select(columns).from(dataRequests).where(partyScope(dataRequests.partyId)).orderBy(desc(dataRequests.id)).limit(50)).map(withUrl), nextCursor: null }));
  }

  getForParty(id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select(columns).from(dataRequests).where(and(partyScope(dataRequests.partyId), eq(dataRequests.id, id)));
      if (!row) throw new AppError('not-found', 'Request not found.');
      return withUrl(row);
    });
  }

  private unseal(resultEnc: string | null) {
    if (!resultEnc) throw new AppError('not-found', 'There is nothing to download.');
    return JSON.parse(decrypt(this.config.get('PII_KEY', { infer: true }), resultEnc)) as unknown;
  }

  downloadForParty(id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select({ resultEnc: dataRequests.resultEnc }).from(dataRequests).where(and(partyScope(dataRequests.partyId), eq(dataRequests.id, id)));
      return this.unseal(row?.resultEnc ?? null);
    });
  }

  download(id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await tx.select().from(dataRequests).where(eq(dataRequests.id, id));
      const data = this.unseal(row?.resultEnc ?? null);
      await this.audit.record({ action: 'export', entity: 'party', entityId: row!.partyId, summary: 'Downloaded a data export', module: 'parties' });
      return data;
    });
  }

  list(partyId?: string) {
    return this.tx.withTx(async (tx) => ({
      items: await tx
        .select({ ...columns, partyName: parties.name })
        .from(dataRequests)
        .innerJoin(parties, eq(parties.id, dataRequests.partyId))
        .where(partyId ? eq(dataRequests.partyId, partyId) : undefined)
        .orderBy(desc(dataRequests.id))
        // shortcut: latest 200; page it when a company has more requests than that.
        .limit(200),
    }));
  }

  decide(user: SessionUser, id: string, approve: boolean, note?: string) {
    if (!approve && !note) throw new AppError('invalid', 'Say why it is refused.');
    return this.tx.withTx(async (tx) => {
      const [r] = await tx.select().from(dataRequests).where(eq(dataRequests.id, id)).for('update');
      if (!r) throw new AppError('not-found', 'Request not found.');
      if (r.status !== 'requested' && !(r.status === 'failed' && approve)) throw new AppError('conflict', 'This was already decided.');
      if (r.createdBy === user.userId) throw new AppError('forbidden', "You can't approve a request you raised.");
      const [row] = await tx
        .update(dataRequests)
        .set({ status: approve ? 'approved' : 'rejected', decidedById: user.userId, decidedAt: this.clock.now(), decisionNote: note, error: null, version: r.version + 1 })
        .where(eq(dataRequests.id, id))
        .returning(columns);
      if (approve) await this.outbox.enqueue(tx, { type: 'data-request.run', payload: { requestId: id } });
      await this.audit.record({ action: 'update', entity: 'party', entityId: r.partyId, summary: `${approve ? 'Approved' : 'Rejected'} a data ${r.kind} request`, module: 'parties', reason: note });
      return row!;
    });
  }

  /** Worker. A refusal (open lease, open order) is recorded for staff, not retried. */
  async run(requestId: string) {
    const [r] = await this.tx.withTx((tx) => tx.select().from(dataRequests).where(and(eq(dataRequests.id, requestId), eq(dataRequests.status, 'approved'))));
    if (!r) return;
    const set = (values: Partial<typeof dataRequests.$inferInsert>) => this.tx.withTx((tx) => tx.update(dataRequests).set(values).where(eq(dataRequests.id, requestId)));
    try {
      const resultEnc =
        r.kind === 'export'
          ? encrypt(this.config.get('PII_KEY', { infer: true }), JSON.stringify(await this.parties.export(r.partyId), (_k, v: unknown) => (typeof v === 'bigint' ? v.toString() : v)))
          : (await this.parties.anonymise(r.partyId, r.reason), null);
      await set({ status: 'done', completedAt: this.clock.now(), resultEnc });
    } catch (error) {
      if (!(error instanceof AppError)) throw error;
      await set({ status: 'failed', error: error.message });
    }
  }
}
