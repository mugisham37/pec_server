export type CalendarItem = { id: string; type: 'event' | 'work' | 'shift' | 'leave' | 'viewing' | 'move-in' | 'move-out' | 'delivery'; title: string; start: Date; end?: Date; /** Date only, no time of day. */ allDay?: boolean; href: string };

const text = (s: string) => s.replace(/([\\;,])/g, '\\$1').replace(/\r?\n/g, '\\n');
const stamp = (d: Date) => d.toISOString().replace(/[-:]|\.\d{3}/g, '');
const day = (d: Date) => d.toISOString().slice(0, 10).replaceAll('-', '');

/** RFC 5545. shortcut: lines aren't folded at 75 octets; Google and Outlook accept long lines. */
export function toIcs(items: CalendarItem[], now: Date) {
  const events = items.flatMap((i) => [
    'BEGIN:VEVENT',
    `UID:${i.type}-${i.id}@pec`,
    `DTSTAMP:${stamp(now)}`,
    ...(i.allDay
      ? [`DTSTART;VALUE=DATE:${day(i.start)}`, `DTEND;VALUE=DATE:${day(new Date((i.end ?? i.start).getTime() + 86_400_000))}`]
      : [`DTSTART:${stamp(i.start)}`, `DTEND:${stamp(i.end ?? new Date(i.start.getTime() + 3_600_000))}`]),
    `SUMMARY:${text(i.title)}`,
    'END:VEVENT',
  ]);
  return ['BEGIN:VCALENDAR', 'VERSION:2.0', 'PRODID:-//PEC//Calendar//EN', ...events, 'END:VCALENDAR', ''].join('\r\n');
}
