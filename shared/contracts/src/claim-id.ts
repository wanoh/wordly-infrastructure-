import { encodeAbiParameters, keccak256, toHex, type Hex } from 'viem';

/** `keccak256("wordplay.achievement.v1")`: the domain mixed into every claim id. */
export const CLAIM_DOMAIN: Hex = keccak256(toHex('wordplay.achievement.v1'));

const UINT64_MAX = (1n << 64n) - 1n;

/**
 * Off-chain mirror of `AchievementRegistry.claimIdOf` (Smart Contracts PRD §4.2):
 * `keccak256(abi.encode(CLAIM_DOMAIN, playerRef, achievementId, periodKey))`.
 * `periodKey` is 0 for one-time achievements, YYYYMM or a season number otherwise.
 * Parity with the contract is pinned by `test-vectors/claimId.json`.
 */
export function claimIdOf(playerRef: Hex, achievementId: Hex, periodKey: bigint): Hex {
  if (periodKey < 0n || periodKey > UINT64_MAX) throw new RangeError('periodKey must fit uint64');
  return keccak256(
    encodeAbiParameters(
      [{ type: 'bytes32' }, { type: 'bytes32' }, { type: 'bytes32' }, { type: 'uint64' }],
      [CLAIM_DOMAIN, playerRef, achievementId, periodKey],
    ),
  );
}
