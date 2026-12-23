import { isProtected, verifyBotToken } from '../shared/bot-check.js';
import { featureOfPath } from '../shared/features.js';
import { rateSurface } from '../shared/rate-surface.js';
import { countRequest, requestStats } from '../shared/request-stats.js';
import { TtlCache } from '../shared/ttl-cache.js';
import { announcementSchema } from './platform.schemas.js';

describe('module switches', () => {
  it('maps public and account URLs to a module, and leaves shared ones alone', () => {
    expect(featureOfPath('/api/public/v1/events/x?y=1')?.feature).toBe('events');
    expect(featureOfPath('/api/public/v1/catalog/products')?.feature).toBe('ecommerce');
    expect(featureOfPath('/api/public/v1/listings')?.feature).toBe('real-estate');
    expect(featureOfPath('/api/account/v1/rent')?.feature).toBe('real-estate');
    expect(featureOfPath('/api/account/v1/payments')).toBeUndefined();
    expect(featureOfPath('/api/v1/events')).toBeUndefined();
  });
});

describe('bot check', () => {
  it('protects the queue, holds and orders only', () => {
    expect(isProtected('POST', '/api/public/v1/queue/gala')).toBe(true);
    expect(isProtected('POST', '/api/public/v1/checkout/orders')).toBe(true);
    expect(isProtected('GET', '/api/public/v1/checkout/orders/t')).toBe(false);
    expect(isProtected('POST', '/api/public/v1/checkout/price')).toBe(false);
  });
  it('simulates outside production and asks Cloudflare when a secret is set', async () => {
    expect(await verifyBotToken(undefined, false, '')).toBe(true);
    expect(await verifyBotToken(undefined, false, 'bot')).toBe(false);
    expect(await verifyBotToken(undefined, true, 'x')).toBe(false);
    const reply = (success: boolean) => (async () => new Response(JSON.stringify({ success }))) as unknown as typeof fetch;
    expect(await verifyBotToken('s', true, 't', '1.1.1.1', reply(true))).toBe(true);
    expect(await verifyBotToken('s', true, 't', undefined, reply(false))).toBe(false);
    expect(await verifyBotToken('s', true, '', undefined, reply(true))).toBe(false);
  });
});

it('rates each surface on its own', () => {
  expect([rateSurface('/api/public/v1/x'), rateSurface('/api/hooks/momo'), rateSurface('/api/v1/me')]).toEqual(['public', 'hooks', 'staff']);
});

it('counts server errors over a five minute window', () => {
  countRequest(200, 1_000_000);
  countRequest(500, 1_001_000);
  expect(requestStats(1_002_000)).toMatchObject({ requests: 2, errors: 1 });
  expect(requestStats(1_000_000 + 301_000).requests).toBe(0);
});

it('does not keep a value loaded before the cache was cleared', async () => {
  const cache = new TtlCache<number>(1000, () => 0);
  await cache.get('a', async () => (cache.clear(), 1));
  expect(await cache.get('a', async () => 2)).toBe(2);
  expect(await cache.get('a', async () => 3)).toBe(2);
});

it('reads announcement dates as whole Kigali days', () => {
  const a = announcementSchema.parse({ message: 'Down tonight', startsAt: '2030-01-01', endsAt: '2030-01-01' });
  expect(a.startsAt!.toISOString()).toBe('2029-12-31T22:00:00.000Z');
  expect(a.endsAt!.getTime()).toBeGreaterThan(a.startsAt!.getTime());
});
