import { describe, expect, it } from 'vitest';
import { reportDue } from './schedules.js';

describe('reportDue', () => {
  const base = { active: true, time: '08:00', day: '' };

  it('matches the hour, weekday and day of month', () => {
    expect(reportDue({ ...base, frequency: 'daily' }, '2026-12-22', 8)).toBe(true);
    expect(reportDue({ ...base, frequency: 'daily' }, '2026-12-22', 9)).toBe(false);
    expect(reportDue({ ...base, frequency: 'weekly' }, '2026-12-21', 8)).toBe(true); // a Monday
    expect(reportDue({ ...base, frequency: 'weekly', day: 'Tue' }, '2026-12-22', 8)).toBe(true);
    expect(reportDue({ ...base, frequency: 'monthly', day: '22' }, '2026-12-22', 8)).toBe(true);
    expect(reportDue({ ...base, frequency: 'monthly' }, '2026-12-22', 8)).toBe(false);
    expect(reportDue({ ...base, frequency: 'daily', active: false }, '2026-12-22', 8)).toBe(false);
  });
});
