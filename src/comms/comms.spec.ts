import { describe, expect, it } from 'vitest';
import { pickTemplate, route } from './comms.rules.js';

describe('comms routing', () => {
  const to = { phone: '+250788123456', email: 'a@b.rw', partyId: 'p' };

  it('drops opted-out and unreachable channels', () => {
    expect(route('rent.due', ['sms', 'email'], to, new Set(['sms'])).map((r) => r.channel)).toEqual(['email']);
    expect(route('rent.due', ['sms', 'email'], { phone: to.phone }, new Set()).map((r) => r.channel)).toEqual(['sms']);
  });

  it('ignores opt-outs for one-time codes', () => {
    expect(route('otp.code', ['sms'], to, new Set(['sms']))).toHaveLength(1);
  });

  it('falls back by language, and respects a switched-off template', () => {
    const rows = [{ channel: 'sms' as const, language: 'en' as const, subject: '', body: 'x', active: false }];
    expect(pickTemplate(rows, 'rent.due', 'sms', 'fr')).toBeNull();
    expect(pickTemplate(rows, 'rent.due', 'email', 'fr')?.subject).toBe('Loyer à payer le {{dueDate}}');
    expect(pickTemplate(rows, 'rent.due', 'email', 'en')?.subject).toBe('Rent due {{dueDate}}');
  });
});
