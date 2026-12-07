import { FEATURE_VALUE_SCHEMAS, Features, FeatureKey } from '@wordplay/schemas';

export interface FeatureRow {
  featureKey: string;
  value: unknown;
}

/**
 * Explorer's version defines every key; a live pass's version overrides key by key
 * (Backend PRD §11). Unknown keys or invalid values are configuration errors and throw.
 */
export function mergeFeatures(
  explorer: readonly FeatureRow[],
  paid: readonly FeatureRow[] = [],
): Features {
  const merged: Record<string, unknown> = {};
  for (const row of [...explorer, ...paid]) {
    const key = FeatureKey.parse(row.featureKey);
    merged[key] = FEATURE_VALUE_SCHEMAS[key].parse(row.value);
  }
  return Features.parse(merged);
}

/** Cache no longer than the TTL nor past the moment the entitlements change. */
export function cacheSeconds(ttlSeconds: number, now: Date, changesAt: Date | null): number {
  if (changesAt === null) return ttlSeconds;
  const until = Math.floor((changesAt.getTime() - now.getTime()) / 1000);
  return Math.max(1, Math.min(ttlSeconds, until));
}
