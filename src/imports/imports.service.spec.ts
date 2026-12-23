import { describe, expect, it } from 'vitest';
import { mapRow, resolveMapping } from './mapping.js';
import { parseCsv, toTable } from './parse.js';

describe('import files', () => {
  it('reads quoted, semicolon CSV with a BOM', () => {
    expect(parseCsv('\ufeffname;note\r\n"Uwase; A";"say ""hi"""\n\n')).toEqual([
      ['name', 'note'],
      ['Uwase; A', 'say "hi"'],
    ]);
  });

  it('keys rows by header and refuses duplicates', () => {
    expect(toTable([['Name', ''], ['A', 'x']])).toEqual({ headers: ['Name'], rows: [{ Name: 'A' }] });
    expect(() => toTable([['a', 'a'], ['1', '2']])).toThrow(/same header/);
  });

  it('auto-matches headers, lets the user override, maps a row', () => {
    const mapping = resolveMapping('customers', ['Full name', 'Tel'], {});
    expect(mapRow({ 'Full name': 'A', Tel: '078' }, mapping)).toEqual({ name: 'A', phone: '078' });
    expect(() => resolveMapping('customers', ['x'], { x: 'nope' })).toThrow(/Unknown field/);
  });
});
