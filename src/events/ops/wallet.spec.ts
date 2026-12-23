import { crc32 } from 'node:zlib';
import { googlePass, pkpass } from './wallet.js';

const p = { code: 'TKT-AB-12345678', qr: 'PEC1.x.y', eventName: 'Jazz', venue: 'KCC', startsAt: new Date('2030-01-01T17:00:00Z'), type: 'VIP', company: 'PEC' };

describe('wallet passes', () => {
  it('builds a readable stored zip', () => {
    const z = pkpass(p);
    expect(z.readUInt32LE(0)).toBe(0x04034b50);
    const size = z.readUInt32LE(18);
    const start = 30 + z.readUInt16LE(26);
    const body = z.subarray(start, start + size);
    expect(crc32(body)).toBe(z.readUInt32LE(14));
    expect(JSON.parse(body.toString()).serialNumber).toBe(p.code);
    expect(z.readUInt32LE(z.length - 22)).toBe(0x06054b50);
  });

  it('marks Google passes unsigned without keys', () => {
    expect(googlePass(p).signed).toBe(false);
  });
});
