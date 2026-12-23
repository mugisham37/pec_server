import { leaveBalance, workingDays } from './hr.rules.js';

it('counts working days and what is left', () => {
  // Fri 2026-12-18 to Mon 2026-12-21
  expect(workingDays('2026-12-18', '2026-12-21')).toBe(2);
  expect(workingDays('2026-12-19', '2026-12-20')).toBe(0);
  expect(leaveBalance(18, [{ days: 5 }, { days: 2 }])).toBe(11);
});
