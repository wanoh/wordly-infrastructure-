import { z } from 'zod';

/** Entitlement feature keys (Shared PRD §3). */
export const FEATURE_KEYS = [
  'practice.daily_limit',
  'rooms.create_daily_limit',
  'stats.level',
  'formats.allowed',
  'history.days',
  'cosmetics.collections',
  'rooms.customization',
] as const;

export const FeatureKey = z.enum(FEATURE_KEYS);
export type FeatureKey = z.output<typeof FeatureKey>;

export const PlanId = z.enum(['explorer', 'plus', 'champion']);
export type PlanId = z.output<typeof PlanId>;

/** Daily allowance: a count per puzzle date, or `null` for unlimited. */
export const DailyLimit = z.int().min(0).nullable();
export type DailyLimit = z.output<typeof DailyLimit>;

export const StatsLevel = z.enum(['basic', 'advanced', 'expanded']);
export type StatsLevel = z.output<typeof StatsLevel>;

/** General PRD §12: Core → Expanded → All eligible. */
export const FormatsTier = z.enum(['core', 'expanded', 'all']);
export type FormatsTier = z.output<typeof FormatsTier>;

export const COSMETIC_COLLECTIONS = ['standard', 'plus', 'premium'] as const;
export const CosmeticCollection = z.enum(COSMETIC_COLLECTIONS);
export type CosmeticCollection = z.output<typeof CosmeticCollection>;

export const CustomizationTier = z.enum(['basic', 'expanded', 'advanced']);
export type CustomizationTier = z.output<typeof CustomizationTier>;

/** A game's format tier follows its `min_tier` (as cosmetics follow theirs to a collection). */
export const FORMAT_OF_TIER = {
  explorer: 'core',
  plus: 'expanded',
  champion: 'all',
} as const satisfies Record<PlanId, FormatsTier>;

/** Ordered tiers: a higher tier includes everything below it. */
const includes =
  <T extends string>(order: readonly T[]) =>
  (have: T, need: T): boolean =>
    order.indexOf(have) >= order.indexOf(need);

/** Whether a plan's `formats.allowed` covers a format tier. */
export const formatsInclude = includes(FormatsTier.options);
/** Whether a plan's `rooms.customization` covers a customization tier. */
export const customizationIncludes = includes(CustomizationTier.options);

/**
 * Value schema per feature key (stored as `plan_features.value` jsonb). Every plan's
 * effective features satisfy `Features`: Explorer defines all keys, paid plans override.
 */
export const FEATURE_VALUE_SCHEMAS = {
  'practice.daily_limit': DailyLimit,
  'rooms.create_daily_limit': DailyLimit,
  'stats.level': StatsLevel,
  'formats.allowed': FormatsTier,
  'history.days': z.int().min(1),
  'cosmetics.collections': z.array(CosmeticCollection).min(1),
  'rooms.customization': CustomizationTier,
} as const satisfies Record<FeatureKey, z.ZodType>;

export const Features = z.strictObject(FEATURE_VALUE_SCHEMAS);
export type Features = z.output<typeof Features>;
export type FeatureValue<K extends FeatureKey> = Features[K];

/** Feature keys whose value is a daily allowance (usable with `consumeLimit`). */
export const LIMIT_FEATURE_KEYS = ['practice.daily_limit', 'rooms.create_daily_limit'] as const;
export const LimitFeatureKey = z.enum(LIMIT_FEATURE_KEYS);
export type LimitFeatureKey = z.output<typeof LimitFeatureKey>;

/** A player's effective entitlements (`GET /v1/me/entitlements`; later part of `GET /v1/me`). */
export const EntitlementsView = z.object({
  plan: PlanId,
  /** Present while a paid pass (active or in grace) applies. */
  activeUntil: z.iso.datetime({ offset: true }).optional(),
  features: Features,
});
export type EntitlementsView = z.output<typeof EntitlementsView>;

/** Today's use of one daily allowance. Periods are puzzle dates in `DAILY_TZ`. */
export const LimitUsageView = z.object({
  used: z.int().min(0),
  /** `null` = unlimited. */
  limit: DailyLimit,
  /** When the count starts again (the next daily reset). */
  resetsAt: z.iso.datetime({ offset: true }),
});
export type LimitUsageView = z.output<typeof LimitUsageView>;

/**
 * `GET /v1/me/entitlements`: the entitlements plus today's usage of each daily allowance,
 * so clients can show "3 practice puzzles left today". Usage is read fresh, never cached.
 */
export const MyEntitlementsView = EntitlementsView.extend({
  usage: z.object({
    'practice.daily_limit': LimitUsageView,
    'rooms.create_daily_limit': LimitUsageView,
  }),
});
export type MyEntitlementsView = z.output<typeof MyEntitlementsView>;
