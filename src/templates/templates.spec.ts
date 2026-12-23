import { describe, expect, it } from 'vitest';
import { missingVariables, renderHtml, signatureHash } from './templates.rules.js';

describe('document templates', () => {
  it('escapes data into the HTML and reports missing variables', () => {
    expect(renderHtml('T', '<p>{{tenant}}</p>', { tenant: '<script>' })).toContain('<p>&lt;script&gt;</p>');
    expect(missingVariables([{ name: 'a', required: true }, { name: 'b' }], {})).toEqual(['a']);
  });

  it('changes the hash when a signed field changes', () => {
    const s = { documentId: 'd', signerPartyId: 'p', signerUserId: null, signerName: 'Ann', method: 'typed', signedAt: new Date(0), ip: null, documentHash: 'h', imageKey: null };
    expect(signatureHash('k', s)).not.toBe(signatureHash('k', { ...s, signerName: 'Bob' }));
  });
});
