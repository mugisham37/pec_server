/** Wallet pass files. Unsigned until the company has signing keys (Apple certificate, Google service account). */
import { execFile } from 'node:child_process';
import { createHash, createSign } from 'node:crypto';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { promisify } from 'node:util';
import { crc32, deflateSync } from 'node:zlib';

export type PassInfo = { code: string; qr: string; eventName: string; venue: string; startsAt: Date; type: string; company: string };

/** A zip with stored (uncompressed) entries, which is all a .pkpass needs. */
export function zip(files: Record<string, Buffer>): Buffer {
  const parts: Buffer[] = [];
  const central: Buffer[] = [];
  let offset = 0;
  for (const [name, body] of Object.entries(files)) {
    const n = Buffer.from(name);
    const sum = crc32(body);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(sum, 14);
    local.writeUInt32LE(body.length, 18);
    local.writeUInt32LE(body.length, 22);
    local.writeUInt16LE(n.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(20, 4);
    entry.writeUInt16LE(20, 6);
    entry.writeUInt32LE(sum, 16);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt32LE(body.length, 24);
    entry.writeUInt16LE(n.length, 28);
    entry.writeUInt32LE(offset, 42);
    parts.push(local, n, body);
    central.push(entry, n);
    offset += 30 + n.length + body.length;
  }
  const dir = Buffer.concat(central);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(central.length / 2, 8);
  end.writeUInt16LE(central.length / 2, 10);
  end.writeUInt32LE(dir.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...parts, dir, end]);
}

/** iOS refuses a pass without an icon: a plain square in the brand's dark ink. */
export function icon(size = 58): Buffer {
  const chunk = (type: string, data: Buffer) => {
    const body = Buffer.concat([Buffer.from(type), data]);
    const out = Buffer.alloc(8 + body.length);
    out.writeUInt32BE(data.length, 0);
    body.copy(out, 4);
    out.writeUInt32BE(crc32(body), 4 + body.length);
    return out;
  };
  const header = Buffer.alloc(13);
  header.writeUInt32BE(size, 0);
  header.writeUInt32BE(size, 4);
  header.set([8, 2], 8);
  const row = Buffer.concat([Buffer.from([0]), Buffer.from(Array.from({ length: size }, () => [24, 32, 48]).flat())]);
  return Buffer.concat([Buffer.from('89504e470d0a1a0a', 'hex'), chunk('IHDR', header), chunk('IDAT', deflateSync(Buffer.concat(Array(size).fill(row)))), chunk('IEND', Buffer.alloc(0))]);
}

/** PEM strings from the environment. */
export type AppleKeys = { cert: string; key: string; wwdr: string; passType: string; team: string };

/** Apple wants a detached PKCS#7 signature of the manifest, which Node cannot build: openssl does. */
async function sign(manifest: Buffer, keys: AppleKeys): Promise<Buffer> {
  const dir = await mkdtemp(join(tmpdir(), 'pkpass-'));
  const at = (name: string) => join(dir, name);
  try {
    for (const [name, body] of [['manifest.json', manifest], ['cert.pem', keys.cert], ['key.pem', keys.key], ['wwdr.pem', keys.wwdr]] as const) await writeFile(at(name), body, { mode: 0o600 });
    await promisify(execFile)('openssl', ['smime', '-sign', '-binary', '-in', at('manifest.json'), '-out', at('signature'), '-outform', 'DER', '-signer', at('cert.pem'), '-inkey', at('key.pem'), '-certfile', at('wwdr.pem')]);
    return await readFile(at('signature'));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
}

export async function pkpass(p: PassInfo, keys?: AppleKeys): Promise<Buffer> {
  const pass = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      passTypeIdentifier: keys?.passType ?? 'pass.rw.pec.ticket',
      teamIdentifier: keys?.team ?? 'UNSIGNED',
      serialNumber: p.code,
      organizationName: p.company,
      description: `Ticket for ${p.eventName}`,
      relevantDate: p.startsAt.toISOString(),
      barcodes: [{ format: 'PKBarcodeFormatQR', message: p.qr, messageEncoding: 'iso-8859-1', altText: p.code }],
      eventTicket: {
        primaryFields: [{ key: 'event', label: 'Event', value: p.eventName }],
        secondaryFields: [{ key: 'venue', label: 'Venue', value: p.venue }, { key: 'when', label: 'Starts', value: p.startsAt.toISOString(), dateStyle: 'PKDateStyleMedium', timeStyle: 'PKDateStyleShort' }],
        auxiliaryFields: [{ key: 'type', label: 'Ticket', value: p.type }],
      },
    }),
  );
  const files: Record<string, Buffer> = { 'pass.json': pass, 'icon.png': icon(29), 'icon@2x.png': icon(58) };
  const manifest = Buffer.from(JSON.stringify(Object.fromEntries(Object.entries(files).map(([name, body]) => [name, createHash('sha1').update(body).digest('hex')]))));
  files['manifest.json'] = manifest;
  if (keys) files.signature = await sign(manifest, keys);
  return zip(files);
}

/** Google Wallet event ticket. With a service account it returns a "Save to Google Wallet" link, else the unsigned object. */
export function googlePass(p: PassInfo, key?: { issuerId: string; email: string; privateKey: string }) {
  const issuer = key?.issuerId ?? 'UNSIGNED';
  const object = {
    id: `${issuer}.${p.code}`,
    classId: `${issuer}.event-ticket`,
    state: 'ACTIVE',
    ticketHolderName: '',
    ticketType: { defaultValue: { language: 'en', value: p.type } },
    barcode: { type: 'QR_CODE', value: p.qr, alternateText: p.code },
    eventName: { defaultValue: { language: 'en', value: p.eventName } },
  };
  if (!key) return { signed: false as const, object };
  const b64 = (v: unknown) => Buffer.from(JSON.stringify(v)).toString('base64url');
  const body = `${b64({ alg: 'RS256', typ: 'JWT' })}.${b64({ iss: key.email, aud: 'google', typ: 'savetowallet', payload: { eventTicketObjects: [object] } })}`;
  const jwt = `${body}.${createSign('RSA-SHA256').update(body).sign(key.privateKey, 'base64url')}`;
  return { signed: true as const, url: `https://pay.google.com/gp/v/save/${jwt}` };
}
