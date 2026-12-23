import { HttpCourier } from './courier.js';

describe('http courier', () => {
  const real = globalThis.fetch;
  afterEach(() => (globalThis.fetch = real));

  it('books a shipment with the order ref as idempotency key', async () => {
    let sent: [string, RequestInit] | undefined;
    globalThis.fetch = (async (url: string, init: RequestInit) => {
      sent = [url, init];
      return new Response(JSON.stringify({ id: 42 }), { status: 201 });
    }) as typeof fetch;
    await expect(new HttpCourier('https://courier.test/v1/', 'key-12345').book({ orderRef: 'ORD-1', address: 'KG 1', phone: '+250788000000', cod: 500n })).resolves.toEqual({ courierRef: '42' });
    expect(sent![0]).toBe('https://courier.test/v1/shipments');
    expect((sent![1].headers as Record<string, string>)['idempotency-key']).toBe('ORD-1');
  });
});
