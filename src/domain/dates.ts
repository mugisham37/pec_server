// shortcut: copied from pec_web/src/domain, move to @pec/contracts package before production
/** Pure Kigali (UTC+2, no DST) date maths on ISO strings. "Now" comes from the caller (shared/clock.ts). */
export const KIGALI_OFFSET = "+02:00";
const DAY = 86_400_000;
/** Kigali calendar date of an instant. */
export function kigaliDate(d: Date | string): string {
  const t = typeof d === "string" ? Date.parse(d) : d.getTime();
  return new Date(t + 2 * 3_600_000).toISOString().slice(0, 10);
}
/** "2026-12-21" + "09:30" → "2026-12-21T09:30:00+02:00". */
export function at(date: string, time = "09:00"): string {
  const [h, m = "00", sec = "00"] = time.split(":");
  return `${date.slice(0, 10)}T${h.padStart(2, "0")}:${m.padStart(2, "0")}:${sec.padStart(2, "0")}${KIGALI_OFFSET}`;
}
const utc = (iso: string) => Date.parse(iso.slice(0, 10) + "T00:00:00Z");
const fmt = (t: number) => new Date(t).toISOString().slice(0, 10);

export function addDays(date: string, n: number): string {
  return fmt(utc(date) + n * DAY);
}
/** Whole days from a to b (b − a). */
export function daysBetween(a: string, b: string): number {
  return Math.round((utc(b) - utc(a)) / DAY);
}
/** Adds months, clamping the day to the month's length (31 Jan + 1 → 28/29 Feb). */
export function addMonths(date: string, n: number): string {
  const [y, m, d] = date.slice(0, 10).split("-").map(Number);
  const total = y * 12 + (m - 1) + n;
  const ny = Math.floor(total / 12);
  const nm = (total % 12) + 1;
  const last = new Date(Date.UTC(ny, nm, 0)).getUTCDate();
  return `${ny}-${String(nm).padStart(2, "0")}-${String(Math.min(d, last)).padStart(2, "0")}`;
}
/** 0 = Sunday … 6 = Saturday, always derived from the date. */
export function weekday(date: string): number {
  return new Date(utc(date)).getUTCDay();
}
/** "2026-12" for a date. */
export function periodOf(date: string): string {
  return date.slice(0, 7);
}
/** Last n periods ending with the one containing `date`, oldest first. */
export function lastPeriods(n: number, date: string): string[] {
  return Array.from({ length: n }, (_, i) => periodOf(addMonths(date.slice(0, 8) + "01", i - n + 1)));
}
export function periodStart(period: string): string {
  return period + "-01";
}
export function periodEnd(period: string): string {
  return addDays(addMonths(periodStart(period), 1), -1);
}
