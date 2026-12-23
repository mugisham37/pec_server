import { z } from 'zod';
import { can } from '../domain/permissions.js';
import { AppError } from './errors.js';
import { uuidv7 } from './ids.js';
import { Money } from './money.js';
import { decodeCursor, toPage } from './pagination.js';
import { toProblem } from './problem.filter.js';

describe('shared', () => {
  it('makes time-ordered UUIDv7', () => {
    expect(uuidv7(1)).toMatch(/^00000000-0001-7[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
    expect(uuidv7(1) < uuidv7(2)).toBe(true);
  });

  it('carries money as digit strings', () => {
    expect(Money.schema.parse('1500000')).toBe(1_500_000n);
    expect(Money.schema.safeParse('1.5').success).toBe(false);
    expect(JSON.stringify({ a: 5n })).toBe('{"a":"5"}');
  });

  it('pages with a cursor and rejects a forged one', () => {
    const page = toPage([1, 2, 3], 2, (n) => n);
    expect(page.items).toEqual([1, 2]);
    expect(decodeCursor(page.nextCursor!, z.number())).toBe(2);
    expect(() => decodeCursor('nope', z.number())).toThrow(AppError);
  });

  it('maps errors to problem+json', () => {
    expect(toProblem(new AppError('not-found', 'x'))).toMatchObject({ status: 404, code: 'not-found' });
    expect(toProblem({ cause: { code: '23505' } })).toMatchObject({ status: 409, code: 'conflict' });
    expect(toProblem(new Error('secret'))).toMatchObject({ status: 500, detail: 'Something went wrong.' });
  });

  it('denies an expired auditor', () => {
    const auditor = { id: 'a', role: 'auditor', status: 'active', accessEndsAt: '2026-01-01' } as const;
    expect(can(auditor, 'reports', 'view', { asOf: '2026-01-01' })).toBe(true);
    expect(can(auditor, 'reports', 'view', { asOf: '2026-01-02' })).toBe(false);
  });
});
