/** Wallet pass files. Both are unsigned until the company has signing keys (Apple certificate, Google service account). */
import { createHash, createSign } from 'node:crypto';
import { crc32 } from 'node:zlib';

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

/**
 * shortcut: no `signature` file and no icon, so iPhones refuse to add it. Sign the manifest with the
 * Pass Type ID certificate (PKCS#7) and add icon.png once PEC has an Apple developer account.
 */
export function pkpass(p: PassInfo): Buffer {
  const pass = Buffer.from(
    JSON.stringify({
      formatVersion: 1,
      passTypeIdentifier: 'pass.rw.pec.ticket',
      teamIdentifier: 'UNSIGNED',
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
  const manifest = Buffer.from(JSON.stringify({ 'pass.json': createHash('sha1').update(pass).digest('hex') }));
  return zip({ 'pass.json': pass, 'manifest.json': manifest });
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
