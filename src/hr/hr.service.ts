import { Injectable } from '@nestjs/common';
import { ConfigService } from '@nestjs/config';
import { and, asc, desc, eq, getTableColumns, sql } from 'drizzle-orm';
import type { z } from 'zod';
import type { Env } from '../config/env.js';
import type { Tx } from '../database/database.module.js';
import { attendance, leaveRequests, leaveTypes, staffRecords } from '../database/schema/compliance.js';
import { users } from '../database/schema/identity.js';
import { documentLinks, documents } from '../database/schema/records.js';
import { TxService } from '../database/tx.service.js';
import type { Action, Module } from '../domain/permissions.js';
import { AuditService } from '../shared/audit/audit.service.js';
import { decrypt, encrypt } from '../shared/auth/secrets.js';
import { assertCan, type SessionUser } from '../shared/auth/session-user.js';
import { Clock } from '../shared/clock.js';
import { AppError } from '../shared/errors.js';
import { StorageService } from '../shared/storage/storage.service.js';
import { CompanyContext } from '../shared/tenancy.js';
import { leaveBalance, workingDays } from './hr.rules.js';
import type * as s from './hr.schemas.js';

type Staff = typeof staffRecords.$inferSelect;

const may = (user: SessionUser, module: Module, action: Action) => {
  try {
    assertCan(user, module, action);
    return true;
  } catch {
    return false;
  }
};

/** Staff records, leave and attendance. HR managers are those who may edit users. */
@Injectable()
export class HrService {
  constructor(
    private readonly tx: TxService,
    private readonly audit: AuditService,
    private readonly clock: Clock,
    private readonly storage: StorageService,
    private readonly config: ConfigService<Env, true>,
  ) {}

  private get key() {
    return this.config.get('PII_KEY', { infer: true });
  }

  /** PII is opened only for HR; pay only for those who may see taxes. */
  private view(user: SessionUser, r: Staff) {
    const { companyId: _, phoneEnc, nationalIdEnc, emergencyPhoneEnc, basic, allowances, dailyRate, ...rest } = r;
    const hr = may(user, 'users', 'edit') || r.userId === user.userId;
    const pay = may(user, 'taxes', 'view') || hr;
    const open = (v: string | null) => (v && hr ? decrypt(this.key, v) : null);
    return { ...rest, phone: open(phoneEnc), nationalId: open(nationalIdEnc), emergencyPhone: open(emergencyPhoneEnc), emergencyName: hr ? r.emergencyName : null, ...(pay && { basic, allowances, dailyRate }) };
  }

  /** Department-bound viewers see their own department. */
  private scope(user: SessionUser) {
    return user.role === 'department-manager' && user.departmentId ? eq(staffRecords.departmentId, user.departmentId as Staff['departmentId']) : undefined;
  }

  list(user: SessionUser) {
    return this.tx.withTx(async (tx) => ({ items: (await tx.select().from(staffRecords).where(this.scope(user)).orderBy(asc(staffRecords.name))).map((r) => this.view(user, r)) }));
  }

  private async load(tx: Tx, id: string) {
    const [r] = await tx.select().from(staffRecords).where(eq(staffRecords.id, id));
    if (!r) throw new AppError('not-found', 'Staff record not found.');
    return r;
  }

  get(user: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const r = await this.load(tx, id);
      if (r.userId !== user.userId) {
        assertCan(user, 'users', 'view', { department: r.departmentId });
        if (user.role === 'department-manager' && r.departmentId !== user.departmentId) throw new AppError('not-found', 'Staff record not found.');
      }
      const files = may(user, 'users', 'edit') || r.userId === user.userId
        ? await tx.select({ id: documents.id, name: documents.name, createdAt: documents.createdAt }).from(documentLinks).innerJoin(documents, eq(documents.id, documentLinks.documentId)).where(and(eq(documentLinks.entityType, 'staff'), eq(documentLinks.entityId, id)))
        : [];
      return { ...this.view(user, r), documents: files, balances: await this.balances(tx, id, Number(this.clock.today().slice(0, 4))) };
    });
  }

  private sealed({ phone, nationalId, emergencyPhone, ...fields }: z.output<typeof s.staffPatch>) {
    const seal = (v: string | null | undefined) => (v === undefined ? undefined : v ? encrypt(this.key, v) : null);
    return { ...fields, phoneEnc: seal(phone), nationalIdEnc: seal(nationalId), emergencyPhoneEnc: seal(emergencyPhone) };
  }

  create(user: SessionUser, body: z.output<typeof s.staffBody>) {
    if (body.category === 'employee' && !body.userId) throw new AppError('invalid', 'Pick the employee\'s user account.');
    return this.tx.withTx(async (tx) => {
      if (body.userId && (await tx.select({ id: staffRecords.id }).from(staffRecords).where(eq(staffRecords.userId, body.userId))).length) throw new AppError('conflict', 'This person already has a staff record.');
      const [r] = await tx.insert(staffRecords).values({ ...this.sealed(body), name: body.name, departmentId: body.departmentId, startDate: body.startDate, companyId: CompanyContext.require().companyId, createdBy: user.userId }).returning();
      await this.audit.record({ action: 'create', entity: 'staff', entityId: r!.id, entityRef: r!.name, module: 'admin', summary: `Added ${r!.name}` });
      return this.view(user, r!);
    });
  }

  update(user: SessionUser, id: string, patch: z.output<typeof s.staffPatch>) {
    return this.tx.withTx(async (tx) => {
      const before = await this.load(tx, id);
      const [r] = await tx.update(staffRecords).set({ ...this.sealed(patch), version: before.version + 1 }).where(eq(staffRecords.id, id)).returning();
      await this.audit.record({ action: 'update', entity: 'staff', entityId: id, entityRef: r!.name, module: 'admin', summary: `Edited ${r!.name}` });
      return this.view(user, r!);
    });
  }

  async addDocument(id: string, input: z.output<typeof s.documentBody>) {
    const upload = await this.storage.verifyUpload(input.uploadKey);
    return this.tx.withTx(async (tx) => {
      const r = await this.load(tx, id);
      const doc = await this.storage.createDocument(tx, upload, { name: input.name, folder: 'hr', confidential: true, link: { entityType: 'staff', entityId: id } });
      await this.audit.record({ action: 'create', entity: 'staff', entityId: id, entityRef: r.name, module: 'admin', summary: `Attached ${input.name}` });
      return { id: doc!.id };
    });
  }

  /* Leave */

  private own(tx: Tx, userId: string) {
    return tx.select().from(staffRecords).where(eq(staffRecords.userId, userId)).then((r) => r[0]);
  }

  private async balances(tx: Tx, staffId: string, year: number) {
    const types = await tx.select().from(leaveTypes).orderBy(asc(leaveTypes.name));
    const taken = await tx
      .select({ typeId: leaveRequests.typeId, days: leaveRequests.days })
      .from(leaveRequests)
      .where(and(eq(leaveRequests.staffId, staffId), eq(leaveRequests.status, 'approved'), sql`${leaveRequests.startDate} between ${`${year}-01-01`} and ${`${year}-12-31`}`));
    return types.map((t) => ({ typeId: t.id, name: t.name, daysPerYear: t.daysPerYear, left: leaveBalance(t.daysPerYear, taken.filter((x) => x.typeId === t.id)) }));
  }

  types() {
    return this.tx.withTx(async (tx) => ({ items: await tx.select().from(leaveTypes).orderBy(asc(leaveTypes.name)) }));
  }

  saveType(user: SessionUser, body: z.output<typeof s.leaveTypeBody>) {
    return this.tx.withTx(async (tx) => {
      const [t] = await tx
        .insert(leaveTypes)
        .values({ ...body, companyId: CompanyContext.require().companyId, createdBy: user.userId })
        .onConflictDoUpdate({ target: [leaveTypes.companyId, leaveTypes.name], set: { daysPerYear: body.daysPerYear, paid: body.paid } })
        .returning();
      await this.audit.record({ action: 'update', entity: 'leave-type', entityId: t!.id, entityRef: t!.name, module: 'admin', summary: `Set ${t!.name}: ${t!.daysPerYear} days` });
      return t!;
    });
  }

  /** My requests and balances. */
  mine(userId: string) {
    return this.tx.withTx(async (tx) => {
      const me = await this.own(tx, userId);
      if (!me) return { staffId: null, balances: [], requests: [], today: null };
      const requests = await tx.select().from(leaveRequests).where(eq(leaveRequests.staffId, me.id)).orderBy(desc(leaveRequests.startDate)).limit(50);
      const [today] = await tx.select().from(attendance).where(and(eq(attendance.staffId, me.id), eq(attendance.day, this.clock.today())));
      return { staffId: me.id, balances: await this.balances(tx, me.id, Number(this.clock.today().slice(0, 4))), requests, today: today ?? null };
    });
  }

  private async mayDecide(tx: Tx, user: SessionUser, staff: Staff) {
    if (staff.userId === user.userId) return false;
    if (may(user, 'users', 'edit')) return true;
    if (!staff.userId) return false;
    const [u] = await tx.select({ managerId: users.managerId }).from(users).where(eq(users.id, staff.userId));
    return u?.managerId === user.userId;
  }

  /** Requests this person may decide, plus their department's for viewers. */
  requests(user: SessionUser, q: z.output<typeof s.leaveQuery>) {
    return this.tx.withTx(async (tx) => {
      const rows = await tx
        .select({ ...getTableColumns(leaveRequests), name: staffRecords.name, type: leaveTypes.name, managerId: users.managerId, userId: staffRecords.userId, departmentId: staffRecords.departmentId })
        .from(leaveRequests)
        .innerJoin(staffRecords, eq(staffRecords.id, leaveRequests.staffId))
        .innerJoin(leaveTypes, eq(leaveTypes.id, leaveRequests.typeId))
        .leftJoin(users, eq(users.id, staffRecords.userId))
        .where(and(q.status ? eq(leaveRequests.status, q.status) : undefined, q.year ? sql`extract(year from ${leaveRequests.startDate}) = ${q.year}` : undefined))
        .orderBy(desc(leaveRequests.startDate))
        .limit(200);
      const all = may(user, 'users', 'edit') || user.role === 'auditor';
      return {
        items: rows
          .filter((r) => all || r.managerId === user.userId || (user.role === 'department-manager' && r.departmentId === user.departmentId))
          .map(({ managerId, userId, ...r }) => ({ ...r, canDecide: r.status === 'requested' && userId !== user.userId && (may(user, 'users', 'edit') || managerId === user.userId) })),
      };
    });
  }

  /** For oneself; HR may file for someone else (casuals have no sign-in). */
  requestLeave(user: SessionUser, body: z.output<typeof s.leaveBody>) {
    return this.tx.withTx(async (tx) => {
      const me = await this.own(tx, user.userId);
      if (body.staffId && body.staffId !== me?.id) assertCan(user, 'users', 'edit');
      const staff = body.staffId ? await this.load(tx, body.staffId) : me;
      if (!staff) throw new AppError('invalid', 'You have no staff record yet. Ask HR to add one.');
      await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${`leave:${staff.id}`}, 0))`);
      const days = workingDays(body.startDate, body.endDate);
      if (!days) throw new AppError('invalid', 'Those dates have no working day.');
      const [clash] = await tx.select({ id: leaveRequests.id }).from(leaveRequests).where(and(eq(leaveRequests.staffId, staff.id), sql`${leaveRequests.status} in ('requested', 'approved')`, sql`${leaveRequests.startDate} <= ${body.endDate} and ${leaveRequests.endDate} >= ${body.startDate}`)).limit(1);
      if (clash) throw new AppError('conflict', 'These dates overlap another request.');
      const balance = (await this.balances(tx, staff.id, Number(body.startDate.slice(0, 4)))).find((b) => b.typeId === body.typeId);
      if (!balance) throw new AppError('not-found', 'Leave type not found.');
      if (days > balance.left) throw new AppError('invalid', `Only ${balance.left} day(s) of ${balance.name} left.`);
      const [r] = await tx.insert(leaveRequests).values({ companyId: CompanyContext.require().companyId, createdBy: user.userId, staffId: staff.id, typeId: body.typeId, startDate: body.startDate, endDate: body.endDate, days, reason: body.reason }).returning();
      await this.audit.record({ action: 'create', entity: 'leave', entityId: r!.id, entityRef: staff.name, module: 'admin', summary: `${staff.name} asked for ${days} day(s) of ${balance.name}` });
      return r!;
    });
  }

  decide(user: SessionUser, id: string, approve: boolean, note?: string) {
    return this.tx.withTx(async (tx) => {
      const [r] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, id)).for('update');
      if (!r) throw new AppError('not-found', 'Request not found.');
      if (r.status !== 'requested') throw new AppError('conflict', 'This was already decided.');
      const staff = await this.load(tx, r.staffId);
      if (!(await this.mayDecide(tx, user, staff))) throw new AppError('forbidden', "You can't decide this request.");
      const [row] = await tx.update(leaveRequests).set({ status: approve ? 'approved' : 'rejected', decidedById: user.userId, decidedAt: this.clock.now(), decisionNote: note, version: r.version + 1 }).where(eq(leaveRequests.id, id)).returning();
      await this.audit.record({ action: 'update', entity: 'leave', entityId: id, entityRef: staff.name, module: 'admin', summary: `${approve ? 'Approved' : 'Rejected'} leave for ${staff.name}`, reason: note });
      return row!;
    });
  }

  cancel(user: SessionUser, id: string) {
    return this.tx.withTx(async (tx) => {
      const me = await this.own(tx, user.userId);
      const [r] = await tx.select().from(leaveRequests).where(eq(leaveRequests.id, id)).for('update');
      if (!r || (r.staffId !== me?.id && !may(user, 'users', 'edit'))) throw new AppError('not-found', 'Request not found.');
      if (r.status === 'cancelled' || r.status === 'rejected' || (r.status === 'approved' && r.startDate <= this.clock.today())) throw new AppError('conflict', "This leave can't be cancelled.");
      const [row] = await tx.update(leaveRequests).set({ status: 'cancelled', version: r.version + 1 }).where(eq(leaveRequests.id, id)).returning();
      await this.audit.record({ action: 'update', entity: 'leave', entityId: id, module: 'admin', summary: 'Cancelled a leave request' });
      return row!;
    });
  }

  /* Attendance */

  /** First call of the day clocks in, the second clocks out. */
  clockSelf(user: SessionUser, source: string) {
    return this.tx.withTx(async (tx) => {
      const me = await this.own(tx, user.userId);
      if (!me) throw new AppError('invalid', 'You have no staff record yet. Ask HR to add one.');
      const day = this.clock.today();
      const [row] = await tx.select().from(attendance).where(and(eq(attendance.staffId, me.id), eq(attendance.day, day))).for('update');
      if (row?.outAt) throw new AppError('conflict', 'You already clocked out today.');
      const now = this.clock.now();
      const [saved] = row
        ? await tx.update(attendance).set({ outAt: now }).where(eq(attendance.id, row.id)).returning()
        : await tx.insert(attendance).values({ companyId: CompanyContext.require().companyId, createdBy: user.userId, staffId: me.id, day, inAt: now, source }).returning();
      await this.audit.record({ action: 'update', entity: 'attendance', entityId: saved!.id, entityRef: me.name, module: 'admin', summary: `${me.name} clocked ${row ? 'out' : 'in'}` });
      return saved!;
    });
  }

  day(user: SessionUser, day = this.clock.today()) {
    return this.tx.withTx(async (tx) => ({
      day,
      items: await tx
        .select({ staffId: staffRecords.id, name: staffRecords.name, category: staffRecords.category, inAt: attendance.inAt, outAt: attendance.outAt, source: attendance.source })
        .from(staffRecords)
        .leftJoin(attendance, and(eq(attendance.staffId, staffRecords.id), eq(attendance.day, day)))
        .where(and(eq(staffRecords.status, 'active'), this.scope(user)))
        .orderBy(asc(staffRecords.name)),
    }));
  }

  /** A supervisor records someone's day (casual workers, forgotten clock-ins). Kigali is UTC+2 all year. */
  record(user: SessionUser, input: z.output<typeof s.attendanceBody>) {
    if (user.role !== 'department-manager') assertCan(user, 'users', 'edit');
    if (input.day > this.clock.today()) throw new AppError('invalid', "You can't record a future day.");
    return this.tx.withTx(async (tx) => {
      const staff = await this.load(tx, input.staffId);
      if (user.role === 'department-manager' && staff.departmentId !== user.departmentId) throw new AppError('forbidden', 'Not your department.');
      const at = (t: string) => new Date(`${input.day}T${t}:00+02:00`);
      const set = { inAt: at(input.inTime), outAt: input.outTime ? at(input.outTime) : null, source: 'supervisor' };
      await tx.insert(attendance).values({ companyId: CompanyContext.require().companyId, createdBy: user.userId, staffId: staff.id, day: input.day, ...set }).onConflictDoUpdate({ target: [attendance.staffId, attendance.day], set });
      await this.audit.record({ action: 'update', entity: 'attendance', entityId: staff.id, entityRef: staff.name, module: 'admin', summary: `Recorded ${staff.name} on ${input.day}` });
      return { ok: true };
    });
  }
}
