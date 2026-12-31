// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {AccessControlDefaultAdminRules} from
    "@openzeppelin/contracts/access/extensions/AccessControlDefaultAdminRules.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";

/// @title AchievementRegistry
/// @author Wordplay
/// @notice Backend-verified achievement attestations: duplicate-proof and revocable
///         (Smart Contracts PRD §4.2). Holds no personal data: `playerRef` is a keyed
///         pseudonym (HMAC of the player id) and `subject` is `address(0)` unless the
///         player consented to publishing their wallet.
/// @dev Not upgradeable. No external calls, no ETH handling, no delegatecall.
contract AchievementRegistry is AccessControlDefaultAdminRules, Pausable {
    /// @notice Defines achievements (governance Safe).
    bytes32 public constant CURATOR_ROLE = keccak256("CURATOR_ROLE");
    /// @notice Records attestations (backend relayer).
    bytes32 public constant ATTESTER_ROLE = keccak256("ATTESTER_ROLE");
    /// @notice Revokes fraudulent attestations (ops Safe).
    bytes32 public constant REVOKER_ROLE = keccak256("REVOKER_ROLE");
    /// @notice Pauses attesting (ops Safe and one ops hot key). Unpause is admin only.
    bytes32 public constant PAUSER_ROLE = keccak256("PAUSER_ROLE");

    /// @notice Most items one `attestBatch` call accepts.
    uint256 public constant MAX_BATCH = 50;
    /// @notice Delay before a default-admin transfer can be accepted.
    uint48 public constant ADMIN_TRANSFER_DELAY = 2 days;
    /// @notice Domain separator mixed into every claim id.
    bytes32 public constant CLAIM_DOMAIN = keccak256("wordplay.achievement.v1");

    /// @notice A defined achievement. `metadataURI` points at public JSON with no personal data.
    struct Achievement {
        bool exists;
        bool active;
        string metadataURI;
    }

    /// @notice One recorded attestation, keyed by its claim id.
    struct Attestation {
        bytes32 playerRef;
        bytes32 achievementId;
        uint64 periodKey;
        address subject;
        uint64 attestedAt;
        bool revoked;
    }

    /// @notice One item of `attestBatch`.
    struct AttestInput {
        bytes32 playerRef;
        bytes32 achievementId;
        uint64 periodKey;
        address subject;
    }

    /// @notice Achievements by id.
    mapping(bytes32 achievementId => Achievement) public achievements;
    /// @notice Attestations by claim id.
    mapping(bytes32 claimId => Attestation) public attestations;

    /// @notice An achievement was defined or its URI / active flag changed.
    /// @param achievementId The achievement id.
    /// @param metadataURI Public metadata JSON.
    /// @param active Whether new attestations are accepted.
    event AchievementDefined(bytes32 indexed achievementId, string metadataURI, bool active); // solhint-disable-line gas-indexed-events
    /// @notice An attestation was recorded.
    /// @param claimId `claimIdOf(playerRef, achievementId, periodKey)`.
    /// @param playerRef Keyed pseudonym of the player.
    /// @param achievementId The achievement id.
    /// @param periodKey 0 for one-time achievements, YYYYMM or a season number otherwise.
    /// @param subject The player's wallet if they opted in, else `address(0)`.
    event AchievementAttested(
        bytes32 indexed claimId,
        bytes32 indexed playerRef,
        bytes32 indexed achievementId,
        uint64 periodKey,
        address subject
    );
    /// @notice An attestation was revoked.
    /// @param claimId The revoked claim.
    /// @param reasonCode Ops reason code (see the runbook).
    event AttestationRevoked(bytes32 indexed claimId, bytes32 reasonCode);

    /// @notice A constructor role holder is the zero address.
    error ZeroAddress();
    /// @notice The achievement id is zero.
    error ZeroAchievementId();
    /// @notice The player reference is zero.
    error ZeroPlayerRef();
    /// @notice The achievement does not exist.
    error UnknownAchievement(bytes32 achievementId);
    /// @notice The achievement exists but is not active.
    error InactiveAchievement(bytes32 achievementId);
    /// @notice This claim was already attested.
    error AlreadyAttested(bytes32 claimId);
    /// @notice No attestation exists for this claim id.
    error UnknownClaim(bytes32 claimId);
    /// @notice This attestation is already revoked.
    error AlreadyRevoked(bytes32 claimId);
    /// @notice The batch is empty or longer than `MAX_BATCH`.
    error InvalidBatchSize(uint256 length);

    /// @param admin Governance Safe: default admin (2-day transfer delay).
    /// @param curator Governance Safe: defines achievements.
    /// @param attester Backend relayer: attests only.
    /// @param revoker Ops Safe: revokes attestations.
    /// @param pausers Ops Safe and ops hot key: pause only.
    /// @notice Grants every role once; later changes go through the default admin.
    constructor(address admin, address curator, address attester, address revoker, address[] memory pausers)
        AccessControlDefaultAdminRules(ADMIN_TRANSFER_DELAY, admin)
    {
        if (curator == address(0) || attester == address(0) || revoker == address(0)) revert ZeroAddress();
        _grantRole(CURATOR_ROLE, curator);
        _grantRole(ATTESTER_ROLE, attester);
        _grantRole(REVOKER_ROLE, revoker);
        uint256 count = pausers.length;
        for (uint256 i = 0; i < count; ++i) {
            if (pausers[i] == address(0)) revert ZeroAddress();
            _grantRole(PAUSER_ROLE, pausers[i]);
        }
    }

    /// @notice Defines an achievement, or updates the URI / active flag of an existing one.
    /// @param id Non-zero achievement id.
    /// @param uri Public metadata JSON (no personal data).
    /// @param active Whether new attestations are accepted.
    function defineAchievement(bytes32 id, string calldata uri, bool active) external onlyRole(CURATOR_ROLE) {
        if (id == bytes32(0)) revert ZeroAchievementId();
        achievements[id] = Achievement({exists: true, active: active, metadataURI: uri});
        emit AchievementDefined(id, uri, active);
    }

    /// @notice Records one attestation. Reverts `AlreadyAttested` on a duplicate claim.
    /// @param playerRef Non-zero keyed pseudonym of the player.
    /// @param achievementId An existing, active achievement.
    /// @param periodKey 0 for one-time achievements, YYYYMM or a season number otherwise.
    /// @param subject The player's wallet if they opted in, else `address(0)`.
    /// @return claimId The recorded claim id.
    function attest(bytes32 playerRef, bytes32 achievementId, uint64 periodKey, address subject)
        external
        onlyRole(ATTESTER_ROLE)
        whenNotPaused
        returns (bytes32 claimId)
    {
        _validate(playerRef, achievementId);
        claimId = claimIdOf(playerRef, achievementId, periodKey);
        if (attestations[claimId].playerRef != bytes32(0)) revert AlreadyAttested(claimId);
        _record(claimId, playerRef, achievementId, periodKey, subject);
    }

    /// @notice Records up to `MAX_BATCH` attestations, skipping claims already recorded
    ///         (including repeats inside the batch). Invalid items revert the whole batch.
    /// @param items 1 to `MAX_BATCH` attestations.
    /// @return recorded How many new attestations were written.
    function attestBatch(AttestInput[] calldata items)
        external
        onlyRole(ATTESTER_ROLE)
        whenNotPaused
        returns (uint256 recorded)
    {
        uint256 length = items.length;
        if (length == 0 || length > MAX_BATCH) revert InvalidBatchSize(length);
        for (uint256 i = 0; i < length; ++i) {
            AttestInput calldata item = items[i];
            _validate(item.playerRef, item.achievementId);
            bytes32 claimId = claimIdOf(item.playerRef, item.achievementId, item.periodKey);
            if (attestations[claimId].playerRef != bytes32(0)) continue;
            _record(claimId, item.playerRef, item.achievementId, item.periodKey, item.subject);
            ++recorded;
        }
    }

    /// @notice Revokes an attestation. Allowed while paused.
    /// @param claimId An attested, unrevoked claim.
    /// @param reasonCode Ops reason code (see the runbook).
    function revoke(bytes32 claimId, bytes32 reasonCode) external onlyRole(REVOKER_ROLE) {
        Attestation storage a = attestations[claimId];
        if (a.playerRef == bytes32(0)) revert UnknownClaim(claimId);
        if (a.revoked) revert AlreadyRevoked(claimId);
        a.revoked = true;
        emit AttestationRevoked(claimId, reasonCode);
    }

    /// @notice Pauses `attest` and `attestBatch`.
    function pause() external onlyRole(PAUSER_ROLE) {
        _pause();
    }

    /// @notice Resumes attesting. Default admin only.
    function unpause() external onlyRole(DEFAULT_ADMIN_ROLE) {
        _unpause();
    }

    /// @notice True when the claim was attested and not revoked.
    /// @param claimId The claim to check.
    /// @return Whether the claim is valid.
    function isValid(bytes32 claimId) external view returns (bool) {
        Attestation storage a = attestations[claimId];
        return a.playerRef != bytes32(0) && !a.revoked;
    }

    /// @notice `keccak256(abi.encode(CLAIM_DOMAIN, playerRef, achievementId, periodKey))`.
    ///         `periodKey` is 0 for one-time achievements, YYYYMM or a season number otherwise.
    /// @param playerRef Keyed pseudonym of the player.
    /// @param achievementId The achievement id.
    /// @param periodKey The period key.
    /// @return The claim id.
    function claimIdOf(bytes32 playerRef, bytes32 achievementId, uint64 periodKey) public pure returns (bytes32) {
        return keccak256(abi.encode(CLAIM_DOMAIN, playerRef, achievementId, periodKey));
    }

    function _validate(bytes32 playerRef, bytes32 achievementId) private view {
        if (playerRef == bytes32(0)) revert ZeroPlayerRef();
        Achievement storage achievement = achievements[achievementId];
        if (!achievement.exists) revert UnknownAchievement(achievementId);
        if (!achievement.active) revert InactiveAchievement(achievementId);
    }

    function _record(bytes32 claimId, bytes32 playerRef, bytes32 achievementId, uint64 periodKey, address subject)
        private
    {
        attestations[claimId] = Attestation({
            playerRef: playerRef,
            achievementId: achievementId,
            periodKey: periodKey,
            subject: subject,
            attestedAt: uint64(block.timestamp),
            revoked: false
        });
        emit AchievementAttested(claimId, playerRef, achievementId, periodKey, subject);
    }
}
