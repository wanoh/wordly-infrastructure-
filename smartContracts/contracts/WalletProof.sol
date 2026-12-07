// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title WalletProof
/// @author Wordplay
/// @notice Lets a MiniPay account prove control of its address without message signing
///         (Smart Contracts PRD §4.1, Decision D-01): the account sends `prove(challenge)`
///         with a one-time challenge issued by the Wordplay backend, which then reads the
///         `Proved` event from the transaction receipt.
/// @dev Stateless by design: no storage, no owner, nothing payable, no fallback/receive, so
///      CELO sent here reverts. Replay protection (single use, bound to address and expiry)
///      lives in the backend. `msg.sender` must be the account itself: meta-transactions and
///      forwarders are deliberately unsupported because they would break the proof.
contract WalletProof {
    /// @notice Emitted once per proof.
    /// @param account The transaction sender, i.e. the account proving control.
    /// @param challenge The backend-issued challenge being answered.
    event Proved(address indexed account, bytes32 indexed challenge);

    /// @notice A zero challenge is never issued by the backend.
    error ZeroChallenge();

    /// @notice Records that `msg.sender` controls its address, for `challenge`.
    /// @param challenge 32-byte value issued by the backend for this account.
    function prove(bytes32 challenge) external {
        if (challenge == bytes32(0)) revert ZeroChallenge();
        emit Proved(msg.sender, challenge);
    }
}
