import { execFileSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { crc32 } from 'node:zlib';
import { googlePass, pkpass } from './wallet.js';

const p = { code: 'TKT-AB-12345678', qr: 'PEC1.x.y', eventName: 'Jazz', venue: 'KCC', startsAt: new Date('2030-01-01T17:00:00Z'), type: 'VIP', company: 'PEC' };

describe('wallet passes', () => {
  it('builds a readable stored zip', async () => {
    const z = await pkpass(p);
    expect(z.readUInt32LE(0)).toBe(0x04034b50);
    const size = z.readUInt32LE(18);
    const start = 30 + z.readUInt16LE(26);
    const body = z.subarray(start, start + size);
    expect(crc32(body)).toBe(z.readUInt32LE(14));
    expect(JSON.parse(body.toString()).serialNumber).toBe(p.code);
    expect(z.readUInt32LE(z.length - 22)).toBe(0x06054b50);
  });

  it('signs the manifest when keys are set', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'pass-'));
    try {
      execFileSync('openssl', ['req', '-x509', '-newkey', 'rsa:2048', '-nodes', '-days', '1', '-subj', '/CN=test', '-keyout', join(dir, 'k'), '-out', join(dir, 'c')], { stdio: 'ignore' });
      const [cert, key] = [readFileSync(join(dir, 'c'), 'utf8'), readFileSync(join(dir, 'k'), 'utf8')];
      const z = await pkpass(p, { cert, key, wwdr: cert, passType: 'pass.rw.test', team: 'TEAM1' });
      const entry = (name: string) => {
        for (let at = 0; z.readUInt32LE(at) === 0x04034b50; ) {
          const [size, len] = [z.readUInt32LE(at + 18), z.readUInt16LE(at + 26)];
          if (z.subarray(at + 30, at + 30 + len).toString() === name) return z.subarray(at + 30 + len, at + 30 + len + size);
          at += 30 + len + size;
        }
        throw new Error(name);
      };
      writeFileSync(join(dir, 'm'), entry('manifest.json'));
      writeFileSync(join(dir, 's'), entry('signature'));
      execFileSync('openssl', ['smime', '-verify', '-binary', '-inform', 'DER', '-in', join(dir, 's'), '-content', join(dir, 'm'), '-noverify', '-out', join(dir, 'o')], { stdio: 'ignore' });
      expect(entry('icon.png').readUInt32BE(16)).toBe(29);
    } finally {
      rmSync(dir, { recursive: true });
    }
  });

  it('marks Google passes unsigned without keys', () => {
    expect(googlePass(p).signed).toBe(false);
  });
});
