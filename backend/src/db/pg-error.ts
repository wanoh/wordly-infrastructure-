/** SQLSTATE codes we branch on. */
export const PG_UNIQUE_VIOLATION = '23505';
export const PG_FOREIGN_KEY_VIOLATION = '23503';
export const PG_CHECK_VIOLATION = '23514';

export interface PgErrorInfo {
  code: string;
  constraint: string | undefined;
}

function asPgError(value: unknown): PgErrorInfo | undefined {
  if (typeof value !== 'object' || value === null || !('code' in value)) return undefined;
  const { code } = value;
  if (typeof code !== 'string' || !/^[0-9A-Z]{5}$/.test(code)) return undefined;
  const constraint =
    'constraint' in value && typeof value.constraint === 'string' ? value.constraint : undefined;
  return { code, constraint };
}

/**
 * Extract the Postgres error from a thrown value. Drizzle wraps driver errors in
 * `DrizzleQueryError` (message = SQL text) with the `pg` error as `cause`.
 */
export function pgErrorOf(err: unknown): PgErrorInfo | undefined {
  let current: unknown = err;
  for (let depth = 0; depth < 5 && current !== undefined; depth++) {
    const info = asPgError(current);
    if (info) return info;
    current =
      typeof current === 'object' && current !== null && 'cause' in current
        ? current.cause
        : undefined;
  }
  return undefined;
}

export function isConstraintViolation(err: unknown, code: string, constraint?: string): boolean {
  const info = pgErrorOf(err);
  return info?.code === code && (constraint === undefined || info.constraint === constraint);
}
