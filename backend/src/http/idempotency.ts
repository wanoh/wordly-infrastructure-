import { createHash } from 'node:crypto';
import { IDEMPOTENCY_HEADER, IdempotencyKey } from '@wordplay/schemas';
import { and, eq } from 'drizzle-orm';
import type { Request } from 'express';
import type { z } from 'zod';
import { idempotencyRecords } from '../db/schema/index.ts';
import type { Database, Transaction } from '../infra/db.ts';
import { AppError } from './errors.ts';

/** `Idempotency-Key` (UUID) is required on POSTs that create resources (Backend PRD §5). */
export function idempotencyKeyOf(req: Request): string {
  const parsed = IdempotencyKey.safeParse(req.get(IDEMPOTENCY_HEADER));
  if (!parsed.success) {
    throw new AppError('VALIDATION_FAILED', `${IDEMPOTENCY_HEADER} header (UUID) is required`);
  }
  return parsed.data;
}

export interface IdempotentOutcome<T> {
  status: number;
  body: T;
  replayed: boolean;
}

/**
 * Runs `fn` once per (scope, player, key) inside one transaction with the record insert.
 * A concurrent request with the same key blocks on the record's primary key until the
 * first commits, then replays its stored response; if the first fails, its transaction
 * (record included) rolls back and the retry runs afresh. Reusing a key with a different
 * request body is `409 IDEMPOTENCY_CONFLICT`.
 *
 * Stored bodies must be safe to replay to the same player (never an unrevealed answer).
 */
export async function idempotent<S extends z.ZodType>(
  db: Database,
  input: { scope: string; playerId: string; key: string; request: unknown; schema: S },
  fn: (tx: Transaction) => Promise<{ status: number; body: z.output<S> }>,
): Promise<IdempotentOutcome<z.output<S>>> {
  const requestHash = createHash('sha256').update(JSON.stringify(input.request)).digest('hex');
  return db.transaction(async (tx) => {
    const inserted = await tx
      .insert(idempotencyRecords)
      .values({
        scope: input.scope,
        playerId: input.playerId,
        key: input.key,
        requestHash,
        status: 'in_progress',
      })
      .onConflictDoNothing()
      .returning({ key: idempotencyRecords.key });

    if (inserted.length === 0) {
      const [record] = await tx
        .select()
        .from(idempotencyRecords)
        .where(
          and(
            eq(idempotencyRecords.scope, input.scope),
            eq(idempotencyRecords.playerId, input.playerId),
            eq(idempotencyRecords.key, input.key),
          ),
        )
        .limit(1);
      if (record?.requestHash !== requestHash) {
        throw new AppError(
          'IDEMPOTENCY_CONFLICT',
          `${IDEMPOTENCY_HEADER} was already used for a different request`,
        );
      }
      if (record.status !== 'done' || record.responseCode === null) {
        // Unreachable while records are only committed as `done`; refuse rather than guess.
        throw new AppError('CONFLICT', 'The original request is still in progress');
      }
      return {
        status: record.responseCode,
        body: input.schema.parse(record.responseBody),
        replayed: true,
      };
    }

    const result = await fn(tx);
    await tx
      .update(idempotencyRecords)
      .set({ status: 'done', responseCode: result.status, responseBody: result.body })
      .where(
        and(
          eq(idempotencyRecords.scope, input.scope),
          eq(idempotencyRecords.playerId, input.playerId),
          eq(idempotencyRecords.key, input.key),
        ),
      );
    return { ...result, replayed: false };
  });
}
