// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

import {WalletProof} from "../contracts/WalletProof.sol";

/// Minimal Foundry-compatible cheatcode interface (Hardhat 3 Solidity tests), declared
/// here instead of depending on forge-std.
interface IVm {
    function prank(address sender) external;
    function deal(address account, uint256 newBalance) external;
    function expectRevert(bytes4 revertData) external;
    function expectEmit(bool checkTopic1, bool checkTopic2, bool checkTopic3, bool checkData, address emitter) external;
}

/// SC-009: rejects zero challenge and value transfers; emits `Proved(sender, challenge)`.
contract WalletProofTest {
    IVm private constant VM = IVm(address(uint160(uint256(keccak256("hevm cheat code")))));

    event Proved(address indexed account, bytes32 indexed challenge);

    error Unexpected();

    WalletProof private proof;

    function setUp() public {
        proof = new WalletProof();
    }

    function test_provesForTheSender() public {
        address account = address(0xA11CE);
        bytes32 challenge = keccak256("challenge");
        VM.expectEmit(true, true, true, true, address(proof));
        emit Proved(account, challenge);
        VM.prank(account);
        proof.prove(challenge);
    }

    function test_rejectsZeroChallenge() public {
        VM.expectRevert(WalletProof.ZeroChallenge.selector);
        proof.prove(bytes32(0));
    }

    /// Fuzz: any non-zero challenge from any sender emits exactly that pair.
    function testFuzz_anyChallengeAnySender(address account, bytes32 challenge) public {
        if (challenge == bytes32(0)) challenge = bytes32(uint256(1));
        VM.expectEmit(true, true, true, true, address(proof));
        emit Proved(account, challenge);
        VM.prank(account);
        proof.prove(challenge);
    }

    /// Fuzz: plain value transfers revert (no receive/fallback), whatever the amount.
    function testFuzz_rejectsValueTransfers(uint96 amount) public {
        VM.deal(address(this), uint256(amount) + 1);
        // solhint-disable-next-line avoid-low-level-calls
        (bool ok,) = address(proof).call{value: uint256(amount) + 1}("");
        if (ok) revert Unexpected();
    }

    /// `prove` is not payable: sending value with it reverts.
    function test_rejectsValueWithProve() public {
        VM.deal(address(this), 1 ether);
        // solhint-disable-next-line avoid-low-level-calls
        (bool ok,) =
            address(proof).call{value: 1}(abi.encodeCall(WalletProof.prove, (keccak256("x"))));
        if (ok) revert Unexpected();
    }

    /// Unknown selectors revert (no fallback).
    function test_rejectsUnknownCalls() public {
        // solhint-disable-next-line avoid-low-level-calls
        (bool ok,) = address(proof).call(abi.encodeWithSignature("owner()"));
        if (ok) revert Unexpected();
    }
}
