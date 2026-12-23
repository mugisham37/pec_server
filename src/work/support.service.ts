import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { InjectDrizzle } from '@nestjs/drizzle';
import { and, asc, desc, eq, lt } from 'drizzle-orm';
import { z } from 'zod';
import { CommsService } from '../comms/comms.service.js';
import type { Env } from '../config/env.js';
import type { Database, Tx } from '../database/database.module.js';
import { companies } from '../database/schema/common.js';
import { users } from '../database/schema/identity.js';
import { supportReplies, supportTickets, workItems } from '../database/schema/work.js';
import { TxService } from '../database/tx.service.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { decrypt, encrypt } from '../shared/auth/secrets.js';
import type { SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { uuidv7 } from '../shared/ids.js';
import { decodeCursor, toPage } from '../shared/pagination.js';
import { CompanyContext } from '../shared/tenancy.js';
import { slaDue, type WorkPriority } from './work.rules.js';
import type * as s from './work.schemas.js';
import { visible, WorkService } from './work.service.js';

type NewTicket = {
  subject: string;
  body: string;
  channel: (typeof supportTickets.$inferInsert)['channel'];
  team: NonNullable<(typeof workItems.$inferInsert)['departmentId']>;
  priority?: WorkPriority;
  partyId?: string;
  contact?: { name: string; email?: string; phone?: string };
};

const columns = {
  id: supportTickets.id,
  ref: supportTickets.ref,
  workItemId: supportTickets.workItemId,
  partyId: supportTickets.partyId,
  subject: supportTickets.subject,
  body: supportTickets.body,
  channel: supportTickets.channel,
  contactName: supportTickets.contactName,
  createdAt: supportTickets.createdAt,
  team: workItems.departmentId,
  status: workItems.status,
  priority: workItems.priority,
  slaDueAt: workItems.slaDueAt,
  assigneeUserId: workItems.assigneeUserId,
  rating: supportTickets.rating,
  ratingComment: supportTickets.ratingComment,
};

@Injectable()
export class SupportService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly comms: CommsService,
    private readonly clock: Clock,
    private readonly config: ConfigService<Env, true>,
    @InjectDrizzle() private readonly db: Database,
    private readonly work: WorkService,
  ) {}

  private async open(tx: Tx, input: NewTicket, createdBy?: string) {
    const { companyId } = CompanyContext.require();
    const id = uuidv7();
    // shortcut: random reference; add a numbering sequence if people need to quote short ones.
    const ref = `SUP-${id.slice(-8).toUpperCase()}`;
    const priority = input.priority ?? 'medium';
    const sla = slaDue(this.clock.now(), priority);
    const [item] = await tx
      .insert(workItems)
      .values({ companyId, createdBy, type: 'support', title: `${ref} · ${input.subject}`, description: input.body, departmentId: input.team, priority, dueAt: sla, slaDueAt: sla, entityType: 'support-ticket', entityId: id })
      .returning({ id: workItems.id });
    const key = this.config.get('PII_KEY', { infer: true });
    const { contact } = input;
    await tx.insert(supportTickets).values({
      id,
      companyId,
      createdBy,
      ref,
      workItemId: item!.id,
      partyId: input.partyId,
      subject: input.subject,
      body: input.body,
      channel: input.channel,
      contactName: contact?.name,
      contactEmail: contact?.email && encrypt(key, contact.email),
      contactPhone: contact?.phone && encrypt(key, contact.phone),
    });
    await this.audit.record({ action: 'create', entity: 'support-ticket', entityId: id, entityRef: ref, module: input.team, summary: `New request: ${input.subject}` });
    return { id, ref };
  }

  create(user: SessionUser, body: z.output<typeof s.ticketSchema>) {
    return this.tx.withTx((tx) => this.open(tx, body, user.userId));
  }

  list(user: SessionUser, q: z.output<typeof s.ticketsQuery>) {
    const before = q.cursor ? decodeCursor(q.cursor, z.uuid()) : undefined;
    const key = this.config.get('PII_KEY', { infer: true });
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select({ ...columns, contactEmail: supportTickets.contactEmail, contactPhone: supportTickets.contactPhone })
        .from(supportTickets)
        .innerJoin(workItems, eq(workItems.id, supportTickets.workItemId))
        .where(
          and(
            visible(user),
            q.team ? eq(workItems.departmentId, q.team) : undefined,
            q.status ? eq(workItems.status, q.status) : undefined,
            q.partyId ? eq(supportTickets.partyId, q.partyId) : undefined,
            before ? lt(supportTickets.id, before) : undefined,
          ),
        )
        .orderBy(desc(supportTickets.id))
        .limit(q.limit + 1);
      const page = toPage(rows, q.limit, (r) => r.id);
      return { ...page, items: page.items.map((r) => ({ ...r, contactEmail: r.contactEmail && decrypt(key, r.contactEmail), contactPhone: r.contactPhone && decrypt(key, r.contactPhone) })) };
    });
  }

  /* Account side: every query is scoped to the party. */

  openForParty(partyId: string, body: z.output<typeof s.accountTicketSchema>) {
    return this.tx.withTx((tx) => this.open(tx, { ...body, partyId, channel: 'account' }));
  }

  private own(tx: Tx, partyId: string, id?: string) {
    return tx
      .select({ id: columns.id, ref: columns.ref, subject: columns.subject, body: columns.body, status: columns.status, createdAt: columns.createdAt, rating: columns.rating })
      .from(supportTickets)
      .innerJoin(workItems, eq(workItems.id, supportTickets.workItemId))
      .where(and(eq(supportTickets.partyId, partyId), id ? eq(supportTickets.id, id) : undefined))
      .orderBy(desc(supportTickets.id))
      .limit(100);
  }

  listForParty(partyId: string) {
    return this.tx.withTx(async (tx) => ({ items: await this.own(tx, partyId) }));
  }

  getForParty(partyId: string, id: string) {
    return this.tx.withTx(async (tx) => {
      const [row] = await this.own(tx, partyId, id);
      if (!row) throw new AppError('not-found', 'Request not found.');
      const rated = row.rating !== null;
      return { ...row, replies: await this.replies(tx, id), actions: [...(row.status === 'cancelled' ? [] : ['reply']), ...(row.status === 'done' && !rated ? ['rate'] : [])] };
    });
  }

  private replies(tx: Tx, ticketId: string) {
    return tx.select({ id: supportReplies.id, fromStaff: supportReplies.fromStaff, body: supportReplies.body, createdAt: supportReplies.createdAt }).from(supportReplies).where(eq(supportReplies.ticketId, ticketId)).orderBy(asc(supportReplies.id));
  }

  /** The requester writes back; a finished ticket opens again. */
  replyForParty(partyId: string, id: string, body: string) {
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const [row] = await this.own(tx, partyId, id);
      if (!row) throw new AppError('not-found', 'Request not found.');
      if (row.status === 'cancelled') throw new AppError('conflict', 'This request is closed.');
      await tx.insert(supportReplies).values({ companyId, ticketId: id, fromStaff: false, partyId, body });
      if (row.status === 'done') {
        const [t] = await tx.select({ workItemId: supportTickets.workItemId }).from(supportTickets).where(eq(supportTickets.id, id));
        await tx.update(workItems).set({ status: 'open', completedAt: null }).where(eq(workItems.id, t!.workItemId));
      }
      await this.audit.record({ action: 'update', entity: 'support-ticket', entityId: id, entityRef: row.ref, summary: `Requester replied on ${row.ref}`, module: 'admin' });
      return { id };
    });
  }

  rateForParty(partyId: string, id: string, { rating, comment }: z.output<typeof s.ratingSchema>) {
    return this.tx.withTx(async (tx) => {
      const [row] = await this.own(tx, partyId, id);
      if (!row) throw new AppError('not-found', 'Request not found.');
      if (row.status !== 'done' || row.rating !== null) throw new AppError('conflict', 'You can rate a request once, after it is closed.');
      await tx.update(supportTickets).set({ rating, ratingComment: comment, ratedAt: this.clock.now() }).where(and(eq(supportTickets.id, id), eq(supportTickets.partyId, partyId)));
      await this.audit.record({ action: 'update', entity: 'support-ticket', entityId: id, entityRef: row.ref, summary: `Rated ${row.ref} ${rating}/5`, module: 'admin' });
      return { id, rating };
    });
  }

  /* Staff desk. */

  /** The ticket, if the user's teams may see it. */
  private async staffTicket(tx: Tx, user: SessionUser, id: string) {
    const key = this.config.get('PII_KEY', { infer: true });
    const [row] = await tx
      .select({ ...columns, contactEmail: supportTickets.contactEmail, contactPhone: supportTickets.contactPhone, assigneeName: users.name })
      .from(supportTickets)
      .innerJoin(workItems, eq(workItems.id, supportTickets.workItemId))
      .leftJoin(users, eq(users.id, workItems.assigneeUserId))
      .where(and(visible(user), eq(supportTickets.id, id)));
    if (!row) throw new AppError('not-found', 'Request not found.');
    return { ...row, contactEmail: row.contactEmail && decrypt(key, row.contactEmail), contactPhone: row.contactPhone && decrypt(key, row.contactPhone) };
  }

  get(user: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => ({ ...(await this.staffTicket(tx, user, id)), replies: await this.replies(tx, id) }));
  }

  /** Assigning and closing go through the work item, which owns both. */
  async assign(user: SessionUser, id: string, assigneeUserId: string | null) {
    const t = await this.tx.withTx((tx) => this.staffTicket(tx, user, id));
    await this.work.update(user, t.workItemId, { assigneeUserId }, undefined);
    return this.get(user, id);
  }

  async setStatus(user: SessionUser, id: string, status: z.output<typeof s.statusSchema>['status']) {
    const t = await this.tx.withTx((tx) => this.staffTicket(tx, user, id));
    await this.work.move(user, t.workItemId, status, undefined);
    return this.get(user, id);
  }

  reply(user: SessionUser, id: string, body: string) {
    const { companyId } = CompanyContext.require();
    return this.tx.withTx(async (tx) => {
      const t = await this.staffTicket(tx, user, id);
      // Saving a comment on the work item checks the user may act on it.
      await this.work.comment(user, t.workItemId, body);
      await tx.insert(supportReplies).values({ companyId, createdBy: user.userId, ticketId: id, fromStaff: true, userId: user.userId, body });
      await this.comms.send(
        'support.reply',
        t.partyId ? { partyId: t.partyId } : { email: t.contactEmail, phone: t.contactPhone, name: t.contactName ?? undefined },
        { ref: t.ref, subject: t.subject, body },
        { type: 'support-ticket', id },
      );
      return { ...(await this.staffTicket(tx, user, id)), replies: await this.replies(tx, id) };
    });
  }

  /** Public contact form: the company comes from the site's slug. */
  async contact({ company, name, email, phone, ...input }: z.output<typeof s.contactSchema>) {
    const [found] = await this.db.select({ id: companies.id }).from(companies).where(and(eq(companies.slug, company), eq(companies.status, 'active')));
    if (!found) throw new AppError('not-found', 'Company not found.');
    return CompanyContext.run({ companyId: found.id }, () =>
      this.tx.withTx(async (tx) => {
        const { ref } = await this.open(tx, { ...input, channel: 'web', contact: { name, email, phone } });
        // Fixed wording: an anonymous caller must not choose what we send to an address.
        await this.comms.send('generic', { email, phone }, {}, undefined, { subject: `We got your message (${ref})`, text: `Thank you. Your reference is ${ref}.` });
        return { ref };
      }),
    );
  }
}
