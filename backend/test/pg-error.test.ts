import { describe, expect, it } from 'vitest';
import {
  PG_CHECK_VIOLATION,
  PG_UNIQUE_VIOLATION,
  isConstraintViolation,
  pgErrorOf,
} from '../src/db/pg-error.ts';

const pg = Object.assign(new Error('duplicate key'), { code: '23505', constraint: 'k' });
const wrapped = new Error('Failed query: insert ...', { cause: pg });

describe('pgErrorOf', () => {
  it('reads a pg error directly or through cause chains', () => {
    expect(pgErrorOf(pg)).toEqual({ code: '23505', constraint: 'k' });
    expect(pgErrorOf(wrapped)).toEqual({ code: '23505', constraint: 'k' });
    expect(pgErrorOf(new Error('a', { cause: wrapped }))).toEqual({
      code: '23505',
      constraint: 'k',
    });
  });

  it('constraint is optional', () => {
    expect(pgErrorOf({ code: '40001' })).toEqual({ code: '40001', constraint: undefined });
  });

  it.each([
    new Error('plain'),
    { code: 'ECONNREFUSED' }, // Node system error, not SQLSTATE
    { code: 23505 },
    null,
    'string',
    undefined,
  ])('returns undefined for %j', (value) => {
    expect(pgErrorOf(value)).toBeUndefined();
  });

  it('stops after a bounded depth', () => {
    let deep: unknown = pg;
    for (let i = 0; i < 6; i++) deep = { cause: deep };
    expect(pgErrorOf(deep)).toBeUndefined();
  });
});

describe('isConstraintViolation', () => {
  it('matches code and optional constraint name', () => {
    expect(isConstraintViolation(wrapped, PG_UNIQUE_VIOLATION)).toBe(true);
    expect(isConstraintViolation(wrapped, PG_UNIQUE_VIOLATION, 'k')).toBe(true);
    expect(isConstraintViolation(wrapped, PG_UNIQUE_VIOLATION, 'other')).toBe(false);
    expect(isConstraintViolation(wrapped, PG_CHECK_VIOLATION)).toBe(false);
  });
});
