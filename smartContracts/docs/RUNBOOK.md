# Smart contracts runbook (ops and governance)

This covers `AchievementRegistry` (Smart Contracts PRD §4.2): deployment, pause, revoke,
role rotation and a compromised relayer key. `WalletProof` is stateless and has no roles,
so nothing in it can be paused, revoked or rotated. Its only operation is the
deployment (§1).

| | Staging | Production |
|---|---|---|
| Network | Celo Sepolia (chain id 11142220) | Celo mainnet (chain id 42220) |
| Hardhat network | `celoSepolia` | `celo` |
| Explorers | sepolia.celoscan.io, celo-sepolia.blockscout.com | celoscan.io, celo.blockscout.com |
| Safe{Wallet} prefix | `celo-sep:` | `celo:` |

## Who holds what

| Role | Holder | Can do |
|---|---|---|
| `DEFAULT_ADMIN_ROLE` | Governance Safe (≥ 2-of-3) | Grant and revoke every other role, unpause. Transfers wait **2 days** |
| `CURATOR_ROLE` | Governance Safe | `defineAchievement` (add, change URI, activate or deactivate) |
| `ATTESTER_ROLE` | Backend relayer (KMS key) | `attest`, `attestBatch`. Nothing else |
| `REVOKER_ROLE` | Ops Safe | `revoke`, also while paused |
| `PAUSER_ROLE` | Ops Safe **and** one ops hot key | `pause` only |

Rules:
- The deployer key never holds a role. Every role is granted in the constructor (§1), so a
  leaked deployer key can do nothing to a deployed registry.
- Each Safe owner is a different person on a different device. The governance Safe and
  the ops Safe are different Safes. Neither is the treasury Safe
  (`docs/runbooks/treasury.md`).
- The relayer key holds only `ATTESTER_ROLE`. It never holds CELO beyond the daily
  budget, and it never controls a Safe.
- Nothing personal goes on-chain (PRD §5). This covers calldata, metadata JSON and
  reason codes. A reason code is a short code from the table in §3, never a player's
  name or a note.

All Safe actions below are made in Safe{Wallet} → New transaction → Transaction Builder.
Paste the registry address, and the ABI from `shared/contracts/src/generated/abis.ts`
(`achievementRegistryAbi`), then pick the function.

---

## 1. Deploy and verify (Sepolia rehearsal first, then mainnet)

Prerequisites (people, not the agent):
1. The governance Safe and the ops Safe exist on the target chain, each at least 2-of-3.
2. The relayer address is known. Staging may use a testnet key. Production uses the KMS key.
3. The ops hot key address is known.
4. A deployer key with a little CELO is stored in the Hardhat keystore or an env var,
   **outside the repo**. Use `CELO_SEPOLIA_DEPLOYER_PRIVATE_KEY` or
   `CELO_DEPLOYER_PRIVATE_KEY`, and `ETHERSCAN_API_KEY` for Celoscan.

Steps (from `smartContracts/`):
1. Copy `ignition/parameters/achievement-registry.example.json` to
   `ignition/parameters/<network>.json`, then fill in the addresses. These are public
   Safe and relayer addresses, so the file can be committed.
2. `pnpm hardhat ignition deploy ignition/modules/AchievementRegistry.ts --network celoSepolia --parameters ignition/parameters/celoSepolia.json --verify`
   The module has no defaults, so a missing parameter stops the deploy. A zero address
   reverts `ZeroAddress`.
3. Check the deployment on the explorer:
   - The source is verified on Celoscan and Blockscout.
   - `defaultAdmin()` is the governance Safe, and `defaultAdminDelay()` is `172800`.
   - `hasRole(<role>, <holder>)` is true for each row of the table above.
   - `hasRole(<role>, <deployer>)` is false for every role.
4. `node --experimental-strip-types scripts/record-deployment.ts --chain 11142220 --contract AchievementRegistry`
   This records the address, tx, block, compiler and commit in `deployments/<chainId>.json`.
   It refuses unknown chains (SC-005).
5. `pnpm --filter smartContracts export`, then commit `deployments/` and `shared/contracts/`.
6. Governance Safe: `defineAchievement(id, uri, true)` for each launch achievement. The
   ids and metadata come from the achievements catalogue (M7-4). Metadata JSON is public:
   name, description and image only.
7. Set the registry address for the backend relayer and indexer (M7-2 and M7-3 env), and
   keep `attestations.enabled` off until the relayer is funded and checked.

## 2. Pause (spam or suspected compromise)

Pausing stops `attest` and `attestBatch`. Revoking still works. Reads and existing
attestations are unaffected.
1. Fastest: the ops hot key calls `pause()`. Otherwise use the ops Safe: Transaction
   Builder → `pause()`.
2. Turn `attestations.enabled` off in the backend, so the relayer stops sending and its
   queue holds.
3. Confirm `paused()` is `true`, and look for the `Paused(account)` event.

Unpause is **governance Safe only**: `unpause()`. Do it only after the cause is fixed
and §3 cleanup is done. Then turn `attestations.enabled` back on.

## 3. Revoke an attestation

Use this for an attestation issued in error or obtained by fraud. A revoked claim stays
revoked, and it can never be re-attested: `attest` answers `AlreadyAttested`. If a
player should hold the achievement after all, award it for a different `periodKey`, or
leave it off-chain.
1. Find the `claimId`. The backend stores it with the award, or compute it with
   `claimIdOf(playerRef, achievementId, periodKey)`.
2. Ops Safe: `revoke(claimId, reasonCode)`. `reasonCode` is a `bytes32` from this table
   (ASCII, right-padded with zeros):

| Code | Use |
|---|---|
| `fraud` | Achievement obtained by cheating or abuse |
| `issued_in_error` | Backend bug or wrong rule |
| `relayer_compromise` | Spam from a compromised relayer key (§5) |

3. Confirm `isValid(claimId)` is `false`, and look for `AttestationRevoked(claimId, reasonCode)`.
4. A batch of revocations is one Safe transaction with several `revoke` calls in
   Transaction Builder.

## 4. Role rotation

Grant before you revoke, so the role is never empty.
1. Governance Safe: `grantRole(role, newHolder)`. Role ids are the `bytes32` constants
   (`ATTESTER_ROLE()` and so on, readable on the explorer).
2. Confirm `hasRole(role, newHolder)`, and move the off-chain user over. For example,
   switch the relayer's key in the backend config.
3. Governance Safe: `revokeRole(role, oldHolder)`. A holder can also give up its own role
   with `renounceRole(role, self)`.

**The default admin works differently.** `grantRole(DEFAULT_ADMIN_ROLE, …)` is refused
(`AccessControlEnforcedDefaultAdminRules`). To move it to a new governance Safe:
1. Old Safe: `beginDefaultAdminTransfer(newSafe)`.
2. Wait **2 days**. `pendingDefaultAdmin()` shows the new admin and the time it can accept.
3. New Safe: `acceptDefaultAdminTransfer()`.
The old Safe can call `cancelDefaultAdminTransfer()` while the transfer is pending. Use
this whenever a Safe's owners change in a way the Safe itself cannot absorb. Use Safe's
own owner management for ordinary owner swaps.

## 5. Relayer key compromise

The impact is limited to spam attestations: the key holds only `ATTESTER_ROLE` (PRD §8).
Signs of it: the backend logs **`relayer nonce used elsewhere`** (error level). That
means a transaction the backend never recorded used the relayer's nonce, so someone else
is signing with the key. Treat it as a compromise.
1. **Pause** (§2): hot key or ops Safe. Turn `attestations.enabled` off.
2. **Rotate** (§4): create a new KMS key, `grantRole(ATTESTER_ROLE, newRelayer)`, then
   `revokeRole(ATTESTER_ROLE, oldRelayer)` from the governance Safe. Fund the new address
   within the daily budget. Disable the old KMS key.
3. **Clean up**:
   - List the `AchievementAttested` events from the old relayer since the suspected
     compromise. The indexer has them (M7-2).
   - Every claim with no matching award in the backend is spam. Revoke those from the
     ops Safe with reason `relayer_compromise` (§3).
4. **Unpause** from the governance Safe, then turn `attestations.enabled` back on.
5. Write the incident up: when, how it was found, the claims revoked, and the key ids.
   Never paste a private key or a KMS credential anywhere.

## 6. Monitoring

- The indexer records every registry event: `AchievementDefined`,
  `AchievementAttested`, `AttestationRevoked`, `Paused`/`Unpaused`, and role and
  admin-transfer events. Any role or admin event is unusual and alerts ops.
- Relayer alerts are log lines from the worker's `relayer.monitor` job (every
  `RELAYER_MONITOR_SECONDS`). Alert on these messages:

| Log message | Level | Meaning and action |
|---|---|---|
| `relayer balance low` | warn | Balance under `RELAYER_MIN_BALANCE_WEI`. Top the relayer address up with CELO (a little, within a few days' budget) |
| `relayer budget reached` | warn | Today's fees and pending fee caps would pass `RELAYER_DAILY_BUDGET_WEI`; sends wait for the next UTC day. Raise the budget only if the volume is expected |
| `relayer tx stuck` | warn | A transaction was fee-bumped `RELAYER_MAX_ATTEMPTS` times and is still unmined. Check the network and the fee market |
| `relayer tx reverted` | warn | An `attestBatch` was mined but reverted: the registry is probably paused or the role was revoked |
| `relayer nonce used elsewhere` | error | Possible key compromise: §5 |
| `relayer does not hold ATTESTER_ROLE` | warn | At boot: grant the role (§4) or fix `RELAYER_KMS_KEY_ID` |
| `indexer lag` | warn | The indexer is more than `INDEXER_LAG_ALERT_BLOCKS` blocks behind |

## 7. Relayer setup (AWS KMS)

The backend signs with an AWS KMS key that never leaves AWS. There is no AWS SDK: the
backend signs its own KMS requests (SigV4).
1. In the AWS account, in the region you will set as `AWS_REGION`, create a KMS key:
   asymmetric, **Sign and verify**, key spec **ECC_SECG_P256K1**. Give it an alias such
   as `alias/wordplay-relayer-staging`. Use one key per environment.
2. Create an IAM user for the backend. Its only policy allows `kms:Sign` and
   `kms:GetPublicKey` on that one key ARN, with `aws:SourceIp` limited to the host's
   outbound IPs (DECISIONS_LOG M1-9). Create an access key for it.
3. Set `RELAYER_SIGNER=kms`, `RELAYER_KMS_KEY_ID`, `AWS_REGION`, `AWS_ACCESS_KEY_ID` and
   `AWS_SECRET_ACCESS_KEY` (as secrets), and `RELAYER_DAILY_BUDGET_WEI`. Optionally set
   `RELAYER_MIN_BALANCE_WEI`.
4. Start the worker. It logs `relayer ready` with the relayer address, which is derived
   from the KMS public key. It also logs `relayer does not hold ATTESTER_ROLE` until step 5.
5. Pass that address as `attester` when deploying the registry (§1), or grant it
   `ATTESTER_ROLE` from the governance Safe (§4). Fund it with a little CELO.
6. To rotate the key: create the new key, give the new address the role, switch
   `RELAYER_KMS_KEY_ID`, then revoke the old address's role and disable the old key (§4).
   Wait until `chain_transactions` has no `pending` rows from the old address first.

## 8. Turning on attestations

Attestations stay off until every step below is done, in this order.

1. Finish §7, so the relayer runs and holds `ATTESTER_ROLE`.
2. Run `pnpm --filter backend seed:all` in the environment. This seeds the achievements
   catalogue.
3. From the curator account, call `defineAchievement` for each achievement where
   `achievements.onchain_eligible = true`. The id must be `keccak256` of the key's UTF-8
   bytes. It is stored as `achievements.onchain_id`, so read it from there. An attestation
   for an undefined or inactive id makes the whole batch revert. The backend then retries
   that batch and marks it `failed` after `ATTESTATION_MAX_ATTEMPTS` tries.
4. Set the feature flag `attestations.enabled` to `true`. Players who opted in and are
   eligible are queued on the next `achievements.attest` run (every
   `ATTESTATION_PROCESS_SECONDS`).
5. Watch these:
   - `warn 'attestations waiting: relayer daily budget reached'`;
   - rows in `achievement_attestations` with `status = 'failed'`; `last_error` holds the
     reason.

To stop new attestations, set the flag to `false`. Rows already sent still settle. For an
emergency stop, pause the registry (§2). To revoke a claim, follow §3; the indexer then
marks the row `revoked`.
