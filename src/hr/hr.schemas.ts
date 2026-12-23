import { z } from 'zod';
import { DepartmentId } from '../domain/common.js';

const date = z.iso.date();
const amount = z.string().regex(/^\d{1,15}$/, 'must be whole RWF as a digit string').transform((s) => BigInt(s));
const text = z.string().trim().max(120);

const staffFields = {
  userId: z.uuid().nullish(),
  name: text.min(2),
  category: z.enum(['employee', 'casual']),
  jobTitle: text,
  departmentId: DepartmentId,
  startDate: date,
  endDate: date.nullish(),
  basic: amount,
  allowances: amount,
  dailyRate: amount,
  rssbNumber: z.string().trim().max(20).nullish(),
  phone: z.string().trim().max(20).nullish(),
  nationalId: z.string().trim().max(30).nullish(),
  emergencyName: text.nullish(),
  emergencyPhone: z.string().trim().max(20).nullish(),
  status: z.enum(['active', 'left']),
};
export const staffBody = z.object({ ...staffFields, category: staffFields.category.default('employee'), jobTitle: staffFields.jobTitle.default(''), basic: amount.default(0n), allowances: amount.default(0n), dailyRate: amount.default(0n), status: staffFields.status.default('active') });
export const staffPatch = z.object(staffFields).partial();
export const documentBody = z.object({ uploadKey: z.string().min(1).max(300), name: z.string().trim().min(1).max(200) });
export const leaveTypeBody = z.object({ name: text.min(2), daysPerYear: z.number().int().min(0).max(366), paid: z.boolean().default(true) });
export const leaveBody = z.object({ staffId: z.uuid().optional(), typeId: z.uuid(), startDate: date, endDate: date, reason: z.string().trim().max(500).default('') }).refine((v) => v.endDate >= v.startDate, { message: 'The end is before the start.', path: ['endDate'] });
export const leaveDecision = z.object({ approve: z.boolean(), note: z.string().trim().max(300).optional() });
export const leaveQuery = z.object({ status: z.enum(['requested', 'approved', 'rejected', 'cancelled']).optional(), year: z.coerce.number().int().min(2000).max(2100).optional() });
export const attendanceQuery = z.object({ day: date.optional() });
const time = z.string().regex(/^([01]\d|2[0-3]):[0-5]\d$/, 'Use HH:MM.');
export const attendanceBody = z.object({ staffId: z.uuid(), day: date, inTime: time, outTime: time.optional() }).refine((v) => !v.outTime || v.outTime > v.inTime, { message: 'Out is before in.', path: ['outTime'] });
