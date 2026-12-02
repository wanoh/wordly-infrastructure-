# Wordplay Smart Contracts — Component PRD (v1.1)

Workspace: `smartContracts/` · Publishes to: `shared/contracts` (ABIs, addresses, types) · Parent: `00_Wordplay_General_PRD.md`

Narrow, verifiable public records on Celo. No game engine, gems, subscriptions, purchases, profiles or private match state on-chain. No token, NFT, marketplace, prize pool or payment contract.

---

## 1. Networks

| Env | Network | Chain ID | Notes |
|---|---|---|---|
| local | Hardhat in-process network | 31337 | unit/integration tests |
| staging | Celo Sepolia | 11142220 | Alfajores is retired — do not use |
| production | Celo Mainnet | 42220 | after independent review |

Explorers: Celoscan (verification via Etherscan v2 API) and Blockscout. MiniPay listing requires verified source on Celoscan and sample transaction links for every user-facing method.

## 2. Tooling (pin exact versions)
Solidity latest stable 0.8.x (pinned, `evmVersion` supported by Celo), Hardhat 3 with `hardhat-toolbox-viem`, Hardhat Ignition for deployments, `@nomicfoundation/hardhat-verify`, OpenZeppelin Contracts v5, Solidity tests + TypeScript (node:test + viem) tests, Slither in CI, `solhint`, coverage. No ethers.js.

## 3. Contracts

| Contract | Purpose | Upgradeable | Milestone |
|---|---|---|---|
| `WalletProof` | User proves control of a MiniPay address by emitting a challenge (D-01) | No (stateless) | M7 (deploy to Sepolia in M3 if D-01 default kept) |
| `AchievementRegistry` | Backend-verified achievement attestations, duplicate-proof, revocable | No | M7 |
| `SeasonRegistry` | Season ids + Merkle roots of final result datasets | No | Phase 2 (spec only) |

Not building: `PlayerRegistry` (rejected — a public wallet↔player map is a privacy cost with no product need; `playerRef` pseudonyms in attestations cover it).

## 4. Specifications

### 4.1 `WalletProof`
```solidity
// SPDX-License-Identifier: MIT
pragma solidity 0.8.x; // pin
contract WalletProof {
    event Proved(address indexed account, bytes32 indexed challenge);
    error ZeroChallenge();
    function prove(bytes32 challenge) external {
        if (challenge == bytes32(0)) revert ZeroChallenge();
        emit Proved(msg.sender, challenge);
    }
}
```
- No storage, no owner, no payable functions, no fallback/receive (ETH/CELO sent reverts).
- Replay protection lives in the backend (challenge single-use, bound to address and expiry).
- `msg.sender` is the MiniPay EOA. Do not support meta-transactions/forwarders (would break the proof).

### 4.2 `AchievementRegistry`

Roles (OpenZeppelin `AccessControlDefaultAdminRules`, admin transfer delay 2 days):
- `DEFAULT_ADMIN_ROLE` — governance Safe (multisig). Grants/revokes roles.
- `CURATOR_ROLE` — governance Safe. Defines achievements.
- `ATTESTER_ROLE` — backend relayer (KMS key). Attests only.
- `REVOKER_ROLE` — ops Safe. Revokes fraudulent attestations.
- `PAUSER_ROLE` — ops Safe + one ops hot key (pause only). Unpause = `DEFAULT_ADMIN_ROLE` only.

Types and state:
```solidity
struct Achievement { bool exists; bool active; string metadataURI; } // URI = public JSON, no personal data
struct Attestation { bytes32 playerRef; bytes32 achievementId; uint64 periodKey; address subject; uint64 attestedAt; bool revoked; }
mapping(bytes32 achievementId => Achievement) public achievements;
mapping(bytes32 claimId => Attestation) public attestations;
uint256 public constant MAX_BATCH = 50;
```

Claim id — computed **on-chain** (backend mirrors it with viem `encodeAbiParameters` + `keccak256`; a shared test vector file lives in `shared/contracts/test-vectors/claimId.json`):
```
claimId = keccak256(abi.encode(keccak256("wordplay.achievement.v1"), playerRef, achievementId, periodKey))
```
`periodKey` = 0 for one-time achievements; `YYYYMM` or season number for repeatable ones.

Functions:
```solidity
function defineAchievement(bytes32 id, string calldata uri, bool active) external onlyRole(CURATOR_ROLE);
function attest(bytes32 playerRef, bytes32 achievementId, uint64 periodKey, address subject)
    external onlyRole(ATTESTER_ROLE) whenNotPaused returns (bytes32 claimId); // reverts AlreadyAttested
function attestBatch(AttestInput[] calldata items)
    external onlyRole(ATTESTER_ROLE) whenNotPaused returns (uint256 recorded); // skips duplicates, reverts if length > MAX_BATCH
function revoke(bytes32 claimId, bytes32 reasonCode) external onlyRole(REVOKER_ROLE); // allowed while paused
function claimIdOf(bytes32 playerRef, bytes32 achievementId, uint64 periodKey) external pure returns (bytes32);
function isValid(bytes32 claimId) external view returns (bool); // exists && !revoked
function pause() external onlyRole(PAUSER_ROLE);
function unpause() external onlyRole(DEFAULT_ADMIN_ROLE);
```
Validation: `playerRef != 0`; achievement exists and active; `subject` may be `address(0)` (default — no wallet published) or the player's wallet only when the player opted in.

Events:
```solidity
event AchievementDefined(bytes32 indexed achievementId, string metadataURI, bool active);
event AchievementAttested(bytes32 indexed claimId, bytes32 indexed playerRef, bytes32 indexed achievementId, uint64 periodKey, address subject);
event AttestationRevoked(bytes32 indexed claimId, bytes32 reasonCode);
```
Custom errors only (no revert strings). No external calls, no ETH handling, no `delegatecall`, no `selfdestruct`.

### 4.3 `SeasonRegistry` (Phase 2, spec only)
`publishSeason(uint64 seasonId, bytes32 merkleRoot, string uri)` by `PUBLISHER_ROLE`, immutable once published, `SeasonPublished` event. Leaves = `keccak256(playerRef, rank, score)`. Not built in MVP.

## 5. Privacy rules (normative)
- Nothing personal in storage, events, calldata or metadata JSON: no nickname, bio, email, phone, country, DOB.
- `playerRef = HMAC-SHA256(PLAYER_REF_SECRET, playerId)` — keyed, so not guessable from a player ID.
- Wallet `subject` published only with recorded `onchain_publish` consent.
- Never hash low-entropy personal data on-chain.
- Players are told in the privacy policy that wallet addresses and transactions are public.

## 6. Deliverables in `smartContracts/`
```
contracts/WalletProof.sol
contracts/AchievementRegistry.sol
test/*.t.sol            Solidity unit + fuzz tests
test/*.test.ts          viem integration tests (incl. claimId vector parity)
ignition/modules/*.ts   deployment modules with role wiring
scripts/export-artifacts.ts   writes ABIs + addresses + chainId to shared/contracts
deployments/<chainId>.json    manifest: address, tx, block, compiler, commit sha
docs/RUNBOOK.md         pause, revoke, role rotation, relayer key compromise
```

## 7. Requirements

| ID | Requirement | Acceptance |
|---|---|---|
| SC-001 | Access control | Every privileged function rejects non-role callers (tests per role) |
| SC-002 | Duplicate prevention | `attest` twice → `AlreadyAttested`; batch skips duplicates and returns count |
| SC-003 | Events | Every state change emits the event above; indexer test decodes them |
| SC-004 | Pause | Pause blocks attest/attestBatch; revoke still works; only admin unpauses |
| SC-005 | Network config | Chain IDs explicit; deploy script refuses unknown chain |
| SC-006 | Tests | ≥ 95% line/branch coverage; fuzz on claimId uniqueness and batch limits; Slither: no high/medium |
| SC-007 | Deployment | Ignition reproducible; source verified on Celoscan + Blockscout; manifest committed |
| SC-008 | Monitoring | Backend indexes all events; relayer balance alert |
| SC-009 | WalletProof | Rejects zero challenge and value transfers; event decodes in backend test |
| SC-010 | Admin rules | Default admin transfer delay enforced; roles held by Safes on Sepolia rehearsal |
| SC-011 | Sample txs | Sample tx links for `prove` recorded for MiniPay submission |

## 8. Security
- Independent review before mainnet; fix all high/medium.
- Relayer holds only `ATTESTER_ROLE`; compromise impact = spam attestations → pause, revoke, rotate role (runbook).
- Governance Safe threshold ≥ 2-of-3; keys held by different people/devices.
- Fees: relayer pays network fees (CELO, or a fee currency via CIP-64); daily budget enforced off-chain.

## 9. Out of scope
ERC-20 gems, tokenized subscriptions, NFTs/marketplace, on-chain guesses/answers/match state, on-chain profiles, payments/escrow, prize pools, permissionless claims.
