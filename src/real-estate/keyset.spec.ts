import { sql } from 'drizzle-orm';
import { describe, expect, it } from 'vitest';
import { keyset, like } from './keyset.js';

const id = '0190b3c4-0000-7000-8000-000000000001';

describe('keyset paging', () => {
  it('continues only the sort it was made for', () => {
    const keys = { name: sql`name`, price: sql`price` };
    const { nextCursor } = keyset({ sort: '-price' }, keys, 'name', sql`id`).page([{ id, key: '5' }, { id, key: '4' }], 1);
    expect(keyset({ sort: '-price', cursor: nextCursor! }, keys, 'name', sql`id`).after).toBeDefined();
    expect(() => keyset({ sort: 'name', cursor: nextCursor! }, keys, 'name', sql`id`)).toThrow('Invalid cursor');
  });

  it('takes LIKE wildcards literally', () => {
    expect(like('50%_a')).toBe('%50\\%\\_a%');
  });
});
