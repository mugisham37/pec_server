import { toIcs } from './ics.js';

it('escapes text and writes timed and all-day entries', () => {
  const out = toIcs(
    [
      { id: '1', type: 'event', title: 'Gala; night, 2', start: new Date('2026-12-31T18:00:00Z'), href: '/' },
      { id: '2', type: 'leave', title: 'Leave', start: new Date('2026-12-24T00:00:00Z'), allDay: true, href: '/' },
    ],
    new Date('2026-12-23T00:00:00Z'),
  );
  expect(out).toContain('SUMMARY:Gala\\; night\\, 2');
  expect(out).toContain('DTSTART:20261231T180000Z');
  expect(out).toContain('DTEND;VALUE=DATE:20261225');
});
