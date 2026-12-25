import { z } from 'zod';

// ---------------------------------------------------------------------------------------
// Gems (General PRD §9, Backend PRD §4.4 / §9): an off-chain, non-transferable balance in
// three buckets. Only the backend's ledger service changes it (CLAUDE.md rule 5). Amounts
// are `bigint` in code and decimal strings on the wire (rule 6).

export const GEM_BUCKETS = ['purchased', 'earned', 'promo'] as const;
export const GemBucket = z.enum(GEM_BUCKETS);
export type GemBucket = z.output<typeof GemBucket>;

/** Spend order (D-11): promo first, then earned, then purchased. */
export const GEM_SPEND_ORDER = [
  'promo',
  'earned',
  'purchased',
] as const satisfies readonly GemBucket[];

export const GEM_TRANSACTION_TYPES = [
  'purchase_credit',
  'reward_credit',
  'promo_credit',
  'spend',
  'refund_reversal',
  'admin_adjustment',
] as const;
export const GemTransactionType = z.enum(GEM_TRANSACTION_TYPES);
export type GemTransactionType = z.output<typeof GemTransactionType>;

export const GEM_ACTOR_TYPES = ['system', 'admin', 'player'] as const;
export const GemActorType = z.enum(GEM_ACTOR_TYPES);
export type GemActorType = z.output<typeof GemActorType>;
