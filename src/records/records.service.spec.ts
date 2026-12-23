import { describe, expect, it } from 'vitest';
import { csvCell, maskIp, modulesOfGroup } from './audit-log.rules.js';
import { deleteBlock, uniqueName } from './documents.rules.js';
import { visibilityOf } from './documents.service.js';

describe('records rules', () => {
  it('keeps tax records ten years and locked files', () => {
    const doc = { folder: 'tax' as const, uploadedAt: '2026-01-05T00:00:00Z', locked: false };
    expect(deleteBlock(doc, '2036-01-04')).toMatch(/2036/);
    expect(deleteBlock(doc, '2036-01-05')).toBeUndefined();
    expect(deleteBlock({ ...doc, folder: 'company', locked: true }, '2026-02-01')).toMatch(/locked/);
  });

  it('never overwrites a name', () => {
    expect(uniqueName('Lease.pdf', ['Lease.pdf', 'Lease (2).pdf'])).toBe('Lease (3).pdf');
  });

  it('hides confidential files from staff', () => {
    expect(visibilityOf({ id: 'u', role: 'department-staff', department: 'events' }).seesConfidential).toBe(false);
    expect(visibilityOf({ id: 'u', role: 'ceo', department: undefined }).seesConfidential).toBe(true);
  });

  it('masks ips, neutralises formulas, groups modules', () => {
    expect(maskIp('41.186.3.9')).toBe('41.186.xx.xx');
    expect(csvCell('=1+1')).toBe("'=1+1");
    expect(modulesOfGroup('tax')).toEqual(['taxes', 'settings.taxes']);
  });
});
