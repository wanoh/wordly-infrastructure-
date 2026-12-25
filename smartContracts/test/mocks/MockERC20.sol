// SPDX-License-Identifier: MIT
pragma solidity 0.8.39;

/// @title MockERC20
/// @author Wordplay
/// @notice Test-only ERC-20 with configurable symbol and decimals, used by the backend's
///         payment verification tests (Implementation Plan M5-5) on a local Hardhat node.
///         Never deployed to a public network.
contract MockERC20 {
    /// @notice ERC-20 transfer event.
    /// @param from Sender.
    /// @param to Recipient.
    /// @param value Amount in base units.
    // ERC-20 standard: `value` is not indexed.
    // solhint-disable-next-line gas-indexed-events
    event Transfer(address indexed from, address indexed to, uint256 value);

    /// @notice Sender balance too low.
    error InsufficientBalance();

    /// @notice Token symbol.
    string public symbol;
    /// @notice Token decimals.
    uint8 public decimals;
    /// @notice Balances by holder.
    mapping(address account => uint256 balance) public balanceOf;

    /// @param symbol_ Token symbol.
    /// @param decimals_ Token decimals.
    constructor(string memory symbol_, uint8 decimals_) {
        symbol = symbol_;
        decimals = decimals_;
    }

    /// @notice Creates `value` tokens for `to` (anyone may mint: test only).
    /// @param to Recipient.
    /// @param value Amount in base units.
    function mint(address to, uint256 value) external {
        balanceOf[to] += value;
        emit Transfer(address(0), to, value);
    }

    /// @notice Moves `value` tokens from the caller to `to`.
    /// @param to Recipient.
    /// @param value Amount in base units.
    /// @return Always true.
    function transfer(address to, uint256 value) external returns (bool) {
        if (balanceOf[msg.sender] < value) revert InsufficientBalance();
        balanceOf[msg.sender] -= value;
        balanceOf[to] += value;
        emit Transfer(msg.sender, to, value);
        return true;
    }
}
