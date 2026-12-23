import { workPriority, workStatus } from '../database/schema/work.js';

export type WorkStatus = (typeof workStatus.enumValues)[number];
export type WorkPriority = (typeof workPriority.enumValues)[number];

const NEXT: Record<WorkStatus, WorkStatus[]> = {
  open: ['assigned', 'in-progress', 'done', 'cancelled'],
  assigned: ['open', 'in-progress', 'blocked', 'done', 'cancelled'],
  'in-progress': ['assigned', 'blocked', 'done', 'cancelled'],
  blocked: ['assigned', 'in-progress', 'cancelled'],
  done: ['open', 'in-progress'],
  cancelled: ['open'],
};

/** Why a status change is refused, or null. */
export function transitionError(from: WorkStatus, to: WorkStatus, assigned: boolean): string | null {
  if (!NEXT[from].includes(to)) return `It can't go from ${from} to ${to}.`;
  if (!assigned && (to === 'assigned' || to === 'in-progress')) return 'Assign someone first.';
  return null;
}

export const SLA_HOURS: Record<WorkPriority, number> = { urgent: 4, high: 24, medium: 72, low: 168 };
export const slaDue = (from: Date, priority: WorkPriority) => new Date(from.getTime() + SLA_HOURS[priority] * 3_600_000);
