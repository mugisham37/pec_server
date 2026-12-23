/** Monday to Friday, both ends included. shortcut: public holidays count as working days; subtract a holiday table when one exists. */
export function workingDays(start: string, end: string): number {
  let n = 0;
  for (let t = Date.parse(`${start}T00:00:00Z`); t <= Date.parse(`${end}T00:00:00Z`); t += 86_400_000) if (new Date(t).getUTCDay() % 6) n++;
  return n;
}

export const leaveBalance = (daysPerYear: number, approved: { days: number }[]) => daysPerYear - approved.reduce((s, l) => s + l.days, 0);
