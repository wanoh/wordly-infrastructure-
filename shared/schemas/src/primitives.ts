import { z } from 'zod';

/** EVM address. Accepts any case; always normalized to lowercase (Backend PRD §4 convention). */
export const Address = z
  .string()
  .regex(/^0x[0-9a-fA-F]{40}$/, 'Expected a 20-byte hex address')
  .transform((value) => value.toLowerCase() as `0x${string}`);
export type Address = z.output<typeof Address>;

/** Arbitrary hex data (`0x` + even number of hex digits). */
export const Hex = z
  .string()
  .regex(/^0x(?:[0-9a-fA-F]{2})*$/, 'Expected 0x-prefixed hex bytes')
  .transform((value) => value.toLowerCase() as `0x${string}`);
export type Hex = z.output<typeof Hex>;

/** 32-byte hex value (tx hashes, wallet-proof challenges). */
export const Bytes32 = z
  .string()
  .regex(/^0x[0-9a-fA-F]{64}$/, 'Expected 32 bytes of hex')
  .transform((value) => value.toLowerCase() as `0x${string}`);
export type Bytes32 = z.output<typeof Bytes32>;

export const TxHash = Bytes32;
export type TxHash = Bytes32;

/** RFC 9562 UUID (all ids are UUID v7, but any version is accepted on the wire). */
export const Uuid = z.uuid();
export type Uuid = z.output<typeof Uuid>;

/**
 * Non-negative integer as a decimal string. Token amounts travel as these on the wire
 * and are `bigint` in code (CLAUDE.md rule 6). Max 78 digits = numeric(78,0).
 */
export const DecimalString = z
  .string()
  .regex(/^(?:0|[1-9][0-9]{0,77})$/, 'Expected a non-negative integer decimal string');
export type DecimalString = z.output<typeof DecimalString>;

export function toDecimalString(value: bigint): DecimalString {
  if (value < 0n) throw new RangeError('DecimalString must be non-negative');
  return value.toString(10);
}

export function parseDecimalString(value: string): bigint {
  return BigInt(DecimalString.parse(value));
}

/** ISO-8601 timestamp with offset, as produced by `Date.prototype.toISOString`. */
export const IsoDateTime = z.iso.datetime({ offset: true });
export type IsoDateTime = z.output<typeof IsoDateTime>;

/** Supported chains (CLAUDE.md rule 10). Alfajores is retired. */
export const CELO_MAINNET_CHAIN_ID = 42220;
export const CELO_SEPOLIA_CHAIN_ID = 11142220;
export const ChainId = z.union([
  z.literal(CELO_MAINNET_CHAIN_ID),
  z.literal(CELO_SEPOLIA_CHAIN_ID),
]);
export type ChainId = z.output<typeof ChainId>;

/** Per-letter evaluation result (General PRD §7.1). */
export const TileFeedback = z.enum(['correct', 'present', 'absent']);
export type TileFeedback = z.output<typeof TileFeedback>;

/** Wire format: one of C|P|A per letter, e.g. "CPAAC" (Shared PRD §3). */
export const FeedbackWire = z.string().regex(/^[CPA]+$/, 'Expected C/P/A per letter');
export type FeedbackWire = z.output<typeof FeedbackWire>;

/** Required on POSTs that create sessions, orders, spends and claims (Backend PRD §5). */
export const IDEMPOTENCY_HEADER = 'Idempotency-Key';
export const IdempotencyKey = z.uuid();
