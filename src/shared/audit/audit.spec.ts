import { GENESIS_HASH } from '../../domain/audit.js';
import { hashAudit, verifyRows } from './audit.service.js';

function chain(n: number) {
  let prevHash = GENESIS_HASH;
  return Array.from({ length: n }, (_, seq) => {
    const row = { id: `e${seq}`, companyId: 'c', seq, action: 'create', entityType: 'bill', entityId: 'b', at: new Date(0), diff: { a: [1, 2] } };
    const sealed = { ...row, prevHash, hash: hashAudit(row as never, prevHash) };
    prevHash = sealed.hash;
    return sealed as never as Parameters<typeof verifyRows>[0][number];
  });
}

describe('audit chain', () => {
  it('verifies an untouched chain', () => expect(verifyRows(chain(3))).toMatchObject({ ok: true, count: 3 }));
  it('finds an edited event', () => {
    const rows = chain(3);
    rows[1] = { ...rows[1], summary: 'edited' };
    expect(verifyRows(rows)).toMatchObject({ ok: false, brokenAt: 1 });
  });
  it('finds a removed event', () => expect(verifyRows(chain(3).filter((r) => r.seq !== 1))).toMatchObject({ ok: false, brokenAt: 2 }));
});
