import { z } from 'zod';

/** Backend PRD §5. Apps never use raw error strings (Shared PRD §2). */
export const ERROR_CODES = [
  'UNAUTHENTICATED',
  'FORBIDDEN',
  'VALIDATION_FAILED',
  'NOT_FOUND',
  'CONFLICT',
  'RATE_LIMITED',
  'IDEMPOTENCY_CONFLICT',
  'PROOF_REQUIRED',
  'WALLET_CONFLICT',
  'ENTITLEMENT_REQUIRED',
  'LIMIT_REACHED',
  'NOT_IN_WORD_LIST',
  'INVALID_GUESS_LENGTH',
  'SESSION_FINISHED',
  'DAILY_ALREADY_PLAYED',
  'ROOM_FULL',
  'ROOM_CLOSED',
  'INSUFFICIENT_GEMS',
  'ITEM_NOT_OWNED',
  'ORDER_EXPIRED',
  'PAYMENT_MISMATCH',
  'PAYMENT_PENDING',
  'TX_ALREADY_USED',
  'CHAIN_UNAVAILABLE',
  'MAINTENANCE',
  // Not in Backend PRD §5 list: needed for unexpected 500s (DECISIONS_LOG M1-6).
  'INTERNAL_ERROR',
] as const;

export const ErrorCode = z.enum(ERROR_CODES);
export type ErrorCode = z.output<typeof ErrorCode>;

/** `{ "error": { code, message, details, requestId } }` (Backend PRD §5). */
export const ErrorEnvelope = z.object({
  error: z.object({
    code: ErrorCode,
    message: z.string(),
    details: z.record(z.string(), z.unknown()).optional(),
    requestId: z.string().min(1),
  }),
});
export type ErrorEnvelope = z.output<typeof ErrorEnvelope>;
