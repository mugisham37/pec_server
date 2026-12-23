import type { scheduleSchema } from '../identity/identity.schemas.js';
import type { z } from 'zod';

export const TZ = 'Africa/Kigali';

/** Cron (Kigali time) of every scheduled job. */
export const SCHEDULES = {
  'checkout-expiry': '* * * * *',
  billing: '*/10 * * * *',
  'late-fees': '0 1 * * *',
  rentals: '15 1 * * *',
  'kpi-snapshots': '30 1 * * *',
  'audit-verify': '0 2 * * *',
  cleanup: '30 3 * * *',
  'daily-digests': '0 7 * * *',
  'approval-reminders': '0 8 * * *',
  'tax-deadlines': '15 8 * * *',
  'approval-escalation': '15 * * * *',
  'report-schedules': '0 * * * *',
} as const;
export type JobName = keyof typeof SCHEDULES;

type Schedule = Pick<z.output<typeof scheduleSchema>, 'frequency' | 'day' | 'time'> & { active: boolean };
const WEEKDAYS = ['sunday', 'monday', 'tuesday', 'wednesday', 'thursday', 'friday', 'saturday'];

/** Whether a report schedule falls in the hour of `date`/`hour` (Kigali). Weekly defaults to Monday, monthly to the 1st. */
export function reportDue(s: Schedule, date: string, hour: number): boolean {
  if (!s.active || Number(s.time.slice(0, 2)) !== hour) return false;
  if (s.frequency === 'daily') return true;
  if (s.frequency === 'monthly') return Number(date.slice(8)) === (Number(s.day) || 1);
  const day = (s.day || 'monday').slice(0, 3).toLowerCase();
  return WEEKDAYS[new Date(`${date}T00:00:00Z`).getUTCDay()]!.startsWith(day);
}
