// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {IAccessControl} from "@openzeppelin/contracts/access/IAccessControl.sol";
import {IAccessControlDefaultAdminRules} from
    "@openzeppelin/contracts/access/extensions/IAccessControlDefaultAdminRules.sol";
import {Pausable} from "@openzeppelin/contracts/utils/Pausable.sol";
import {AchievementRegistry} from "../contracts/AchievementRegistry.sol";

/// Minimal Foundry-compatible cheatcode interface (Hardhat 3 Solidity tests).
interface IVm {
    function prank(address sender) external;
    function warp(uint256 newTimestamp) external;
    function expectRevert(bytes4 revertData) external;
    function expectRevert(bytes calldata revertData) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData, address emitter) external;
}

/// SC-001…SC-004, SC-006 (fuzz on claimId uniqueness and batch limits), SC-010 (admin delay).
contract AchievementRegistryTest {
    IVm private constant VM = IVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    address private constant ADMIN = address(0xAD);
    address private constant CURATOR = address(0xC0);
    address private constant ATTESTER = address(0xA7);
    address private constant REVOKER = address(0x4E);
    address private constant OPS_SAFE = address(0x5AFE);
    address private constant HOT_KEY = address(0x407);
    address private constant STRANGER = address(0xBAD);

    bytes32 private constant ACH = keccak256("first-win");
    bytes32 private constant PLAYER = keccak256("player-ref");

    event AchievementDefined(bytes32 indexed achievementId, string metadataURI, bool active); // solhint-disable-line gas-indexed-events
    event AchievementAttested(
        bytes32 indexed claimId,
        bytes32 indexed playerRef,
        bytes32 indexed achievementId,
        uint64 periodKey,
        address subject
    );
    event AttestationRevoked(bytes32 indexed claimId, bytes32 reasonCode);

    error Unexpected();

    AchievementRegistry private reg;

    function setUp() public {
        address[] memory pausers = new address[](2);
        pausers[0] = OPS_SAFE;
        pausers[1] = HOT_KEY;
        reg = new AchievementRegistry(ADMIN, CURATOR, ATTESTER, REVOKER, pausers);
        VM.prank(CURATOR);
        reg.defineAchievement(ACH, "ipfs://first-win.json", true);
    }

    function _check(bool ok) private pure {
        if (!ok) revert Unexpected();
    }

    function _unauthorized(address account, bytes32 role) private pure returns (bytes memory) {
        return abi.encodeWithSelector(IAccessControl.AccessControlUnauthorizedAccount.selector, account, role);
    }

    function _items(uint256 n, uint256 seed) private pure returns (AchievementRegistry.AttestInput[] memory items) {
        items = new AchievementRegistry.AttestInput[](n);
        for (uint256 i = 0; i < n; ++i) {
            items[i] = AchievementRegistry.AttestInput({
                playerRef: keccak256(abi.encode(seed, i)),
                achievementId: ACH,
                periodKey: 0,
                subject: address(0)
            });
        }
    }

    // ── Construction and roles (SC-001, SC-010) ─────────────────────────────

    function test_constructorWiresRoles() public view {
        _check(reg.hasRole(reg.DEFAULT_ADMIN_ROLE(), ADMIN));
        _check(reg.hasRole(reg.CURATOR_ROLE(), CURATOR));
        _check(reg.hasRole(reg.ATTESTER_ROLE(), ATTESTER));
        _check(reg.hasRole(reg.REVOKER_ROLE(), REVOKER));
        _check(reg.hasRole(reg.PAUSER_ROLE(), OPS_SAFE));
        _check(reg.hasRole(reg.PAUSER_ROLE(), HOT_KEY));
        _check(!reg.hasRole(reg.DEFAULT_ADMIN_ROLE(), address(this)));
        _check(reg.defaultAdmin() == ADMIN);
        _check(reg.defaultAdminDelay() == 2 days);
    }

    function test_constructorRejectsZeroAddresses() public {
        address[] memory none = new address[](0);
        VM.expectRevert(AchievementRegistry.ZeroAddress.selector);
        new AchievementRegistry(ADMIN, address(0), ATTESTER, REVOKER, none);
        VM.expectRevert(AchievementRegistry.ZeroAddress.selector);
        new AchievementRegistry(ADMIN, CURATOR, address(0), REVOKER, none);
        VM.expectRevert(AchievementRegistry.ZeroAddress.selector);
        new AchievementRegistry(ADMIN, CURATOR, ATTESTER, address(0), none);
        address[] memory zero = new address[](1);
        VM.expectRevert(AchievementRegistry.ZeroAddress.selector);
        new AchievementRegistry(ADMIN, CURATOR, ATTESTER, REVOKER, zero);
        VM.expectRevert(
            abi.encodeWithSelector(IAccessControlDefaultAdminRules.AccessControlInvalidDefaultAdmin.selector, address(0))
        );
        new AchievementRegistry(address(0), CURATOR, ATTESTER, REVOKER, none);
    }

    function test_defineRequiresCurator() public {
        VM.expectRevert(_unauthorized(STRANGER, reg.CURATOR_ROLE()));
        VM.prank(STRANGER);
        reg.defineAchievement(ACH, "x", true);
        // The admin is not implicitly a curator.
        VM.expectRevert(_unauthorized(ADMIN, reg.CURATOR_ROLE()));
        VM.prank(ADMIN);
        reg.defineAchievement(ACH, "x", true);
    }

    function test_attestRequiresAttester() public {
        VM.expectRevert(_unauthorized(CURATOR, reg.ATTESTER_ROLE()));
        VM.prank(CURATOR);
        reg.attest(PLAYER, ACH, 0, address(0));
        VM.expectRevert(_unauthorized(STRANGER, reg.ATTESTER_ROLE()));
        VM.prank(STRANGER);
        reg.attestBatch(_items(1, 1));
    }

    function test_revokeRequiresRevoker() public {
        VM.prank(ATTESTER);
        bytes32 claimId = reg.attest(PLAYER, ACH, 0, address(0));
        VM.expectRevert(_unauthorized(ATTESTER, reg.REVOKER_ROLE()));
        VM.prank(ATTESTER);
        reg.revoke(claimId, "fraud");
    }

    function test_pauseRequiresPauserAndUnpauseRequiresAdmin() public {
        VM.expectRevert(_unauthorized(STRANGER, reg.PAUSER_ROLE()));
        VM.prank(STRANGER);
        reg.pause();
        VM.prank(HOT_KEY);
        reg.pause();
        // A pauser (even the ops Safe) cannot unpause.
        VM.expectRevert(_unauthorized(OPS_SAFE, reg.DEFAULT_ADMIN_ROLE()));
        VM.prank(OPS_SAFE);
        reg.unpause();
        VM.prank(ADMIN);
        reg.unpause();
        _check(!reg.paused());
    }

    function test_roleGrantsAreAdminOnly() public {
        bytes32 attesterRole = reg.ATTESTER_ROLE();
        VM.expectRevert(_unauthorized(CURATOR, reg.DEFAULT_ADMIN_ROLE()));
        VM.prank(CURATOR);
        reg.grantRole(attesterRole, STRANGER);
        VM.prank(ADMIN);
        reg.grantRole(attesterRole, STRANGER);
        _check(reg.hasRole(attesterRole, STRANGER));
        VM.prank(ADMIN);
        reg.revokeRole(attesterRole, ATTESTER);
        _check(!reg.hasRole(attesterRole, ATTESTER));
    }

    function test_adminTransferWaitsTwoDays() public {
        address next = address(0x2AD);
        VM.warp(1_000_000);
        VM.prank(ADMIN);
        reg.beginDefaultAdminTransfer(next);
        (, uint48 schedule) = reg.pendingDefaultAdmin();
        _check(schedule == 1_000_000 + 2 days);
        VM.warp(1_000_000 + 2 days - 1);
        VM.expectRevert(
            abi.encodeWithSelector(IAccessControlDefaultAdminRules.AccessControlEnforcedDefaultAdminDelay.selector, schedule)
        );
        VM.prank(next);
        reg.acceptDefaultAdminTransfer();
        VM.warp(1_000_000 + 2 days + 1);
        VM.prank(next);
        reg.acceptDefaultAdminTransfer();
        _check(reg.defaultAdmin() == next);
        _check(!reg.hasRole(reg.DEFAULT_ADMIN_ROLE(), ADMIN));
    }

    function test_defaultAdminCannotBeGrantedDirectly() public {
        bytes32 adminRole = reg.DEFAULT_ADMIN_ROLE();
        VM.expectRevert(IAccessControlDefaultAdminRules.AccessControlEnforcedDefaultAdminRules.selector);
        VM.prank(ADMIN);
        reg.grantRole(adminRole, STRANGER);
    }

    // ── Achievements ─────────────────────────────────────────────────────────

    function test_defineEmitsAndUpdates() public {
        bytes32 id = keccak256("streak-7");
        VM.expectEmit(true, true, true, true, address(reg));
        emit AchievementDefined(id, "ipfs://a", true);
        VM.prank(CURATOR);
        reg.defineAchievement(id, "ipfs://a", true);
        VM.prank(CURATOR);
        reg.defineAchievement(id, "ipfs://b", false);
        (bool exists, bool active, string memory uri) = reg.achievements(id);
        _check(exists && !active && keccak256(bytes(uri)) == keccak256("ipfs://b"));
    }

    function test_defineRejectsZeroId() public {
        VM.expectRevert(AchievementRegistry.ZeroAchievementId.selector);
        VM.prank(CURATOR);
        reg.defineAchievement(bytes32(0), "x", true);
    }

    // ── Attest (SC-002, SC-003) ─────────────────────────────────────────────

    function test_attestRecordsAndEmits() public {
        bytes32 expected = reg.claimIdOf(PLAYER, ACH, 202612);
        VM.warp(1_800_000_000);
        VM.expectEmit(true, true, true, true, address(reg));
        emit AchievementAttested(expected, PLAYER, ACH, 202612, address(0xCAFE));
        VM.prank(ATTESTER);
        bytes32 claimId = reg.attest(PLAYER, ACH, 202612, address(0xCAFE));
        _check(claimId == expected);
        (bytes32 p, bytes32 a, uint64 period, address subject, uint64 attestedAt, bool revoked) = reg.attestations(claimId);
        _check(p == PLAYER && a == ACH && period == 202612 && subject == address(0xCAFE));
        _check(attestedAt == 1_800_000_000 && !revoked);
        _check(reg.isValid(claimId));
    }

    function test_attestTwiceReverts() public {
        VM.prank(ATTESTER);
        bytes32 claimId = reg.attest(PLAYER, ACH, 0, address(0));
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.AlreadyAttested.selector, claimId));
        VM.prank(ATTESTER);
        reg.attest(PLAYER, ACH, 0, address(0xCAFE));
    }

    function test_attestAfterRevokeStillDuplicate() public {
        VM.prank(ATTESTER);
        bytes32 claimId = reg.attest(PLAYER, ACH, 0, address(0));
        VM.prank(REVOKER);
        reg.revoke(claimId, "fraud");
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.AlreadyAttested.selector, claimId));
        VM.prank(ATTESTER);
        reg.attest(PLAYER, ACH, 0, address(0));
    }

    function test_attestValidation() public {
        VM.expectRevert(AchievementRegistry.ZeroPlayerRef.selector);
        VM.prank(ATTESTER);
        reg.attest(bytes32(0), ACH, 0, address(0));

        bytes32 unknown = keccak256("unknown");
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.UnknownAchievement.selector, unknown));
        VM.prank(ATTESTER);
        reg.attest(PLAYER, unknown, 0, address(0));

        VM.prank(CURATOR);
        reg.defineAchievement(ACH, "ipfs://first-win.json", false);
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.InactiveAchievement.selector, ACH));
        VM.prank(ATTESTER);
        reg.attest(PLAYER, ACH, 0, address(0));
    }

    function test_unattestedClaimIsInvalid() public view {
        _check(!reg.isValid(reg.claimIdOf(PLAYER, ACH, 0)));
    }

    // ── Batch (SC-002) ──────────────────────────────────────────────────────

    function test_batchSkipsDuplicatesAndCounts() public {
        VM.prank(ATTESTER);
        reg.attest(keccak256(abi.encode(uint256(7), uint256(0))), ACH, 0, address(0));
        AchievementRegistry.AttestInput[] memory items = _items(4, 7);
        items[3] = items[1]; // repeat inside the batch
        VM.prank(ATTESTER);
        uint256 recorded = reg.attestBatch(items);
        _check(recorded == 2);
        _check(reg.isValid(reg.claimIdOf(items[1].playerRef, ACH, 0)));
        _check(reg.isValid(reg.claimIdOf(items[2].playerRef, ACH, 0)));
    }

    function test_batchSizeLimits() public {
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.InvalidBatchSize.selector, 0));
        VM.prank(ATTESTER);
        reg.attestBatch(_items(0, 1));
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.InvalidBatchSize.selector, 51));
        VM.prank(ATTESTER);
        reg.attestBatch(_items(51, 1));
        VM.prank(ATTESTER);
        _check(reg.attestBatch(_items(50, 1)) == 50);
    }

    function test_batchInvalidItemRevertsWhole() public {
        AchievementRegistry.AttestInput[] memory items = _items(3, 9);
        items[2].playerRef = bytes32(0);
        VM.expectRevert(AchievementRegistry.ZeroPlayerRef.selector);
        VM.prank(ATTESTER);
        reg.attestBatch(items);
        _check(!reg.isValid(reg.claimIdOf(items[0].playerRef, ACH, 0)));
    }

    // ── Revoke and pause (SC-004) ───────────────────────────────────────────

    function test_revokeEmitsAndInvalidates() public {
        VM.prank(ATTESTER);
        bytes32 claimId = reg.attest(PLAYER, ACH, 0, address(0));
        VM.expectEmit(true, true, true, true, address(reg));
        emit AttestationRevoked(claimId, "fraud");
        VM.prank(REVOKER);
        reg.revoke(claimId, "fraud");
        _check(!reg.isValid(claimId));
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.AlreadyRevoked.selector, claimId));
        VM.prank(REVOKER);
        reg.revoke(claimId, "fraud");
    }

    function test_revokeUnknownReverts() public {
        bytes32 claimId = reg.claimIdOf(PLAYER, ACH, 0);
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.UnknownClaim.selector, claimId));
        VM.prank(REVOKER);
        reg.revoke(claimId, "fraud");
    }

    function test_pauseBlocksAttestButNotRevoke() public {
        VM.prank(ATTESTER);
        bytes32 claimId = reg.attest(PLAYER, ACH, 0, address(0));
        VM.prank(OPS_SAFE);
        reg.pause();
        VM.expectRevert(Pausable.EnforcedPause.selector);
        VM.prank(ATTESTER);
        reg.attest(keccak256("other"), ACH, 0, address(0));
        VM.expectRevert(Pausable.EnforcedPause.selector);
        VM.prank(ATTESTER);
        reg.attestBatch(_items(1, 3));
        VM.prank(REVOKER);
        reg.revoke(claimId, "fraud");
        _check(!reg.isValid(claimId));
    }

    // ── Fuzz (SC-006) ───────────────────────────────────────────────────────

    /// The on-chain claim id is exactly the documented encoding.
    function testFuzz_claimIdMatchesEncoding(bytes32 playerRef, bytes32 achievementId, uint64 periodKey) public view {
        bytes32 expected =
            keccak256(abi.encode(keccak256("wordplay.achievement.v1"), playerRef, achievementId, periodKey));
        _check(reg.claimIdOf(playerRef, achievementId, periodKey) == expected);
    }

    /// Different (playerRef, achievementId, periodKey) triples give different claim ids.
    function testFuzz_claimIdUnique(bytes32 p1, bytes32 a1, uint64 k1, bytes32 p2, bytes32 a2, uint64 k2)
        public
        view
    {
        if (p1 == p2 && a1 == a2 && k1 == k2) return;
        _check(reg.claimIdOf(p1, a1, k1) != reg.claimIdOf(p2, a2, k2));
    }

    /// Any non-zero player and period can be attested once and only once.
    function testFuzz_attestOnce(bytes32 playerRef, uint64 periodKey, address subject) public {
        if (playerRef == bytes32(0)) playerRef = bytes32(uint256(1));
        VM.prank(ATTESTER);
        bytes32 claimId = reg.attest(playerRef, ACH, periodKey, subject);
        _check(reg.isValid(claimId));
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.AlreadyAttested.selector, claimId));
        VM.prank(ATTESTER);
        reg.attest(playerRef, ACH, periodKey, subject);
    }

    /// Batches of 1…MAX_BATCH record every distinct item; replaying records none.
    function testFuzz_batchWithinLimit(uint8 rawLength, uint256 seed) public {
        uint256 length = (uint256(rawLength) % reg.MAX_BATCH()) + 1;
        AchievementRegistry.AttestInput[] memory items = _items(length, seed);
        VM.prank(ATTESTER);
        _check(reg.attestBatch(items) == length);
        VM.prank(ATTESTER);
        _check(reg.attestBatch(items) == 0);
    }

    /// Any batch longer than MAX_BATCH reverts.
    function testFuzz_batchOverLimit(uint8 extra) public {
        uint256 length = reg.MAX_BATCH() + 1 + (uint256(extra) % 20);
        VM.expectRevert(abi.encodeWithSelector(AchievementRegistry.InvalidBatchSize.selector, length));
        VM.prank(ATTESTER);
        reg.attestBatch(_items(length, 1));
    }
}
