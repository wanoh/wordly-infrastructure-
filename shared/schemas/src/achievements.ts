import { z } from 'zod';
import { Bytes32, ChainId, IsoDateTime, TxHash } from './primitives.js';

// ---------------------------------------------------------------------------
// Achievements (General PRD §13; Backend PRD §4.7, §5.8, §12). Cosmetic only: an award
// may unlock a cosmetic, never gems (PO decision 2026-12-31).
// ---------------------------------------------------------------------------

export const ACHIEVEMENT_PERIODS = ['none', 'season', 'month'] as const;
export const AchievementPeriod = z.enum(ACHIEVEMENT_PERIODS);
export type AchievementPeriod = z.output<typeof AchievementPeriod>;

export const AchievementView = z
  .object({
    key: z.string().min(1).max(64),
    name: z.string(),
    description: z.string(),
    /** Public asset path of the badge artwork. */
    icon: z.string(),
    /** Can be published on Celo (with the player's opt-in). */
    onchainEligible: z.boolean(),
    repeatable: z.boolean(),
    period: AchievementPeriod,
    /** Cosmetic unlocked by earning it, if any. */
    cosmeticSku: z.string().nullable(),
  })
  .meta({ id: 'AchievementView' });
export type AchievementView = z.output<typeof AchievementView>;

export const AchievementsResponse = z.object({ achievements: z.array(AchievementView) });
export type AchievementsResponse = z.output<typeof AchievementsResponse>;

export const ATTESTATION_STATUSES = [
  'queued',
  'submitted',
  'confirmed',
  'failed',
  'revoked',
  'skipped',
] as const;
export const AttestationStatus = z.enum(ATTESTATION_STATUSES);
export type AttestationStatus = z.output<typeof AttestationStatus>;

export const AttestationView = z.object({
  status: AttestationStatus,
  claimId: Bytes32,
  chainId: ChainId,
  /** The transaction that published it, once sent. Clients link it to the explorer. */
  txHash: TxHash.nullable(),
  /** Whether the wallet (not only the pseudonym) is part of the attestation. */
  includesWallet: z.boolean(),
});
export type AttestationView = z.output<typeof AttestationView>;

export const MyAchievementItem = z.object({
  key: z.string(),
  /** Decimal: 0 for one-time achievements, YYYYMM or a season number otherwise. */
  periodKey: z.string().regex(/^\d{1,20}$/u),
  awardedAt: IsoDateTime,
  attestation: AttestationView.nullable(),
});
export type MyAchievementItem = z.output<typeof MyAchievementItem>;

/**
 * Version of the "Publish on Celo" explanation the clients show (public, permanent).
 * Bump with any change to that text; the backend records the grant with this version.
 */
export const ONCHAIN_PUBLISH_CONSENT_VERSION = 'v1';

export const OnchainPublishView = z
  .object({
    /** The player opted in to publishing achievements on Celo. */
    granted: z.boolean(),
    grantedAt: IsoDateTime.nullable(),
    /** Publishing is switched on for everyone (`attestations.enabled`). */
    attestationsEnabled: z.boolean(),
    /** Eligible now: a verified wallet, or an account old enough. */
    eligible: z.boolean(),
    /** When an account-age-only player becomes eligible (null when eligible or never). */
    eligibleFrom: IsoDateTime.nullable(),
    /** A verified wallet exists, so it would be published with the pseudonym. */
    includesWallet: z.boolean(),
  })
  .meta({ id: 'OnchainPublishView' });
export type OnchainPublishView = z.output<typeof OnchainPublishView>;

export const MyAchievementsResponse = z.object({
  achievements: z.array(MyAchievementItem),
  onchain: OnchainPublishView,
});
export type MyAchievementsResponse = z.output<typeof MyAchievementsResponse>;

/** `PUT /me/consents/onchain` (Backend PRD §5.8). */
export const SetOnchainConsentRequest = z.object({ granted: z.boolean() });
export type SetOnchainConsentRequest = z.output<typeof SetOnchainConsentRequest>;
