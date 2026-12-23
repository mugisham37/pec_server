import type { ExecutionContext } from '@nestjs/common';
import { PgDialect } from 'drizzle-orm/pg-core';
import { parties } from '../database/schema/parties.js';
import { AccessGuard } from '../shared/auth/access.guard.js';
import type { Access } from '../shared/auth/decorators.js';
import { Clock } from '../shared/clock.js';
import { AccountContext, partyScope } from './account/account.context.js';
import { ACCOUNT_COOKIE, accountCsrf, AccountGuard } from './account/account.guard.js';
import { LIMITS, otpThrottle } from './account/otp.rules.js';
import { duplicateGroups, findMatch, normalizePhone, sealContact } from './identity.js';

const reflector = (access: Access) => ({ getAllAndOverride: () => access }) as never;
const http = (request: object) => ({ getHandler: () => null, getClass: () => null, switchToHttp: () => ({ getRequest: () => request }) }) as unknown as ExecutionContext;
const clock = Clock.at('2026-12-23T09:00:00+02:00');

class Guard extends AccountGuard {
  protected override async session() {
    return { sessionId: 's1', accountId: 'a1', partyId: 'p1', companyId: 'c1' };
  }
}
const account = (access: Access, request: object) => new Guard(reflector(access), { get: () => 'secret' } as never, clock, {} as never).canActivate(http(request));
const staff = (access: Access, request: object) =>
  new AccessGuard(reflector(access), { get: () => 'secret' } as never, clock, { canActivate: async () => true } as never, {} as never).canActivate(http(request));

describe('guard routing', () => {
  const cookie = `${ACCOUNT_COOKIE}=t`;
  it('staff guard skips account and public routes, not staff ones', async () => {
    await expect(staff({ kind: 'account' }, { method: 'POST', headers: {} })).resolves.toBe(true);
    await expect(staff({ kind: 'public' }, { method: 'POST', headers: {} })).resolves.toBe(true);
    // A party cookie is not a staff session.
    await expect(staff({ kind: 'signed-in' }, { method: 'GET', headers: { cookie }, user: null })).rejects.toThrow('Sign in');
  });
  it('account guard ignores staff and public routes', async () => {
    await expect(account({ kind: 'signed-in' }, { headers: {} })).resolves.toBe(true);
    await expect(account({ kind: 'public' }, { headers: {} })).resolves.toBe(true);
  });
  it('account routes need the cookie, and CSRF on writes', async () => {
    await expect(account({ kind: 'account' }, { method: 'GET', headers: {} })).rejects.toThrow('Sign in');
    await expect(account({ kind: 'account' }, { method: 'POST', headers: { cookie } })).rejects.toThrow('CSRF');
    const request: { party?: unknown; method: string; headers: object } = { method: 'POST', headers: { cookie, 'x-csrf-token': accountCsrf('secret', 's1') } };
    await expect(account({ kind: 'account' }, request)).resolves.toBe(true);
    expect(request.party).toMatchObject({ partyId: 'p1', companyId: 'c1' });
  });
});

describe('code throttling', () => {
  const now = clock.now();
  const ago = (s: number) => new Date(now.getTime() - s * 1000);
  it('allows the first code', () => expect(otpThrottle([], 0, now)).toBeUndefined());
  it('makes a resend wait', () => expect(otpThrottle([ago(30)], 1, now)).toMatch('minute'));
  it('caps per number and per IP', () => {
    expect(otpThrottle(Array.from({ length: LIMITS.perHour }, (_, i) => ago(120 + i)), 0, now)).toMatch('hour');
    expect(otpThrottle([], LIMITS.perIpHour, now)).toMatch('hour');
  });
});

describe('duplicate detection', () => {
  const key = 'k'.repeat(32);
  it('sees one phone however it is written', () => {
    expect(normalizePhone('0788 123 456')).toBe('+250788123456');
    expect(sealContact(key, { phone: '0788123456' }).phoneBidx).toBe(sealContact(key, { phone: '+250 788 123 456' }).phoneBidx);
    expect(sealContact(key, { email: 'A@x.rw ' }).emailBidx).toBe(sealContact(key, { email: 'a@x.rw' }).emailBidx);
  });
  it('matches by phone but never across different TINs', () => {
    const rows = [{ id: 'a', phoneBidx: 'p', tin: '111111111' }];
    expect(findMatch(rows, { phoneBidx: 'p' })?.id).toBe('a');
    expect(findMatch(rows, { phoneBidx: 'p', tin: '222222222' })).toBeUndefined();
    expect(findMatch(rows, {})).toBeUndefined();
  });
  it('groups shared TIN, phone and email once', () => {
    expect(duplicateGroups([{ id: 'a', phoneBidx: 'p', emailBidx: 'e' }, { id: 'b', phoneBidx: 'p', emailBidx: 'e' }, { id: 'c', tin: 't' }])).toEqual([{ on: 'phone', ids: ['a', 'b'] }]);
  });
});

describe('party scoping', () => {
  it('fails closed outside an account request', () => expect(() => partyScope(parties.id)).toThrow('Sign in'));
  it('filters by the signed-in party', () => {
    const query = AccountContext.run({ partyId: 'p1', companyId: 'c1' }, () => new PgDialect().sqlToQuery(partyScope(parties.id)));
    expect(query.params).toEqual(['p1']);
  });
});
