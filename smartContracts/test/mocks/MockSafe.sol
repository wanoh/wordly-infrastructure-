// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title MockSafe
/// @author Wordplay
/// @notice Test-only stand-in for a Safe multisig's read functions (`VERSION`,
///         `getThreshold`, `getOwners`, as in Safe v1.4.1), used by the backend's treasury
///         check tests (Implementation Plan M5-8) on a local Hardhat node. Holds no funds,
///         executes nothing. Never deployed to a public network.
contract MockSafe {
    /// @notice Safe contract version string.
    string public constant VERSION = "1.4.1";

    /// @notice Signatures required.
    uint256 private immutable _THRESHOLD;
    /// @notice Owner addresses.
    address[] private _owners;

    /// @param owners_ Owner addresses.
    /// @param threshold_ Signatures required.
    constructor(address[] memory owners_, uint256 threshold_) {
        _owners = owners_;
        _THRESHOLD = threshold_;
    }

    /// @notice Signatures required.
    /// @return The threshold.
    function getThreshold() external view returns (uint256) {
        return _THRESHOLD;
    }

    /// @notice Owner addresses.
    /// @return The owners.
    function getOwners() external view returns (address[] memory) {
        return _owners;
    }
}
