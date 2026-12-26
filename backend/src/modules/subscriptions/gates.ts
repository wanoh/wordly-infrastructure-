import {
  FORMAT_OF_TIER,
  PlanId,
  customizationIncludes,
  formatsInclude,
  type CustomizationTier,
  type RoomSettings,
} from '@wordplay/schemas';
import { AppError } from '../../http/errors.ts';
import type { Entitlements } from './entitlements.service.ts';

type FeatureReader = Pick<Entitlements, 'feature'>;

/**
 * `formats.allowed` (General PRD §12: Core → Expanded → All eligible). A game's format
 * tier follows its `min_tier`. Refuses with `403 ENTITLEMENT_REQUIRED {feature, required}`.
 */
export async function requireFormat(
  entitlements: FeatureReader,
  playerId: string,
  gameMinTier: string,
): Promise<void> {
  const required = FORMAT_OF_TIER[PlanId.parse(gameMinTier)];
  const allowed = await entitlements.feature(playerId, 'formats.allowed');
  if (!formatsInclude(allowed, required)) {
    throw new AppError('ENTITLEMENT_REQUIRED', 'This game format needs a higher pass', {
      details: { feature: 'formats.allowed', required },
    });
  }
}

/**
 * The customization tier each room setting needs. No setting is defined yet (no PRD lists
 * the options; logged in DECISIONS_LOG for the PO): a new field in `RoomSettings` names its
 * tier here, and `requireCustomization` enforces it on room creation.
 */
const SETTING_TIERS: Partial<Record<string, CustomizationTier>> = {};

/** The highest tier among the settings a host chose (`basic` when none needs more). */
export function requiredCustomization(settings: RoomSettings): CustomizationTier {
  let required: CustomizationTier = 'basic';
  for (const key of Object.keys(settings)) {
    const tier = SETTING_TIERS[key];
    if (tier !== undefined && !customizationIncludes(required, tier)) required = tier;
  }
  return required;
}

/** `rooms.customization` (General PRD §12): Basic → Expanded → Advanced. */
export async function requireCustomization(
  entitlements: FeatureReader,
  playerId: string,
  settings: RoomSettings,
): Promise<void> {
  const required = requiredCustomization(settings);
  if (required === 'basic') return;
  const allowed = await entitlements.feature(playerId, 'rooms.customization');
  if (!customizationIncludes(allowed, required)) {
    throw new AppError('ENTITLEMENT_REQUIRED', 'These room settings need a higher pass', {
      details: { feature: 'rooms.customization', required },
    });
  }
}
