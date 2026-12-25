import { z } from 'zod';
import { DecimalString } from './primitives.js';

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

// Rewards (Backend PRD §4.4 / §9) --------------------------------------------------------

/** Buckets a reward may credit (purchased gems come only from payments). */
export const REWARD_BUCKETS = ['earned', 'promo'] as const satisfies readonly GemBucket[];
export const RewardBucket = z.enum(REWARD_BUCKETS);

export const REWARD_PERIODS = ['day', 'week', 'lifetime'] as const;
export const RewardPeriod = z.enum(REWARD_PERIODS);
export type RewardPeriod = z.output<typeof RewardPeriod>;

/** Rule keys are config (`reward_rules.key`): lower-case, digits and underscores. */
export const RewardRuleKey = z.string().regex(/^[a-z][a-z0-9_]{1,63}$/u);

/** One reward granted by an action (e.g. in the guess that finished today's puzzle). */
export const RewardGrantView = z.object({
  ruleKey: RewardRuleKey,
  gems: DecimalString,
  bucket: RewardBucket,
});
export type RewardGrantView = z.output<typeof RewardGrantView>;

/** `GET /v1/economy/balance` (Backend PRD §5.5): per bucket and in total. */
export const GemBalanceView = z.object({
  purchased: DecimalString,
  earned: DecimalString,
  promo: DecimalString,
  total: DecimalString,
});
export type GemBalanceView = z.output<typeof GemBalanceView>;
