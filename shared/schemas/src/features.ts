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
