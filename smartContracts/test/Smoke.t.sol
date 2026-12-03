// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// M1-7 placeholder: proves the Solidity test runner and pinned compiler work.
/// Replaced by WalletProof tests in M3-0.
contract SmokeTest {
    error Broken();

    function test_toolchainCompilesAndRuns() public pure {
        if (keccak256("wordplay") == bytes32(0)) revert Broken();
    }
}
