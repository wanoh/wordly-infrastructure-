# Wordplay — Loopholes, Gaps and Risks found in PRD v1.0

Each item: what v1.0 missed → impact → fix (and where v1.1 handles it). Severity: **Critical** = blocks build or launch / money or account loss · **High** = exploitable or likely rejection · **Medium** = quality, cost or legal exposure.

---

## Critical

**L1. MiniPay authentication cannot work as written.**
v1.0 says "use the supported identity/session verification mechanism" and "never trust address-only claims". MiniPay auto-connects, forbids a connect button, and forbids asking users to sign a message to access or authenticate. No documented verifiable session mechanism exists. Without a fix, anyone could call your API with any public address and act as that player.
Fix: device credential on first use + one-off `WalletProof` transaction for new devices, recovery and linking; payments also prove control; squatting defence; ask MiniPay team (M0-1). → General §6.3, Backend §6, Contracts §4.1.

**L2. No payment rail, and no way to tie a payment to an order.**
MiniPay has no in-app purchase API and no recurring debit. A plain stablecoin transfer carries no order reference. Risks: one tx credited twice, someone else's transfer claimed, underpayment, 6- vs 18-decimal mistakes (1 000 000 000 000× errors), testnet tokens with different decimals.
Fix: server-quoted orders, `txHash` submission, receipt verification (from = player wallet, to = treasury, token, amount, confirmations), `used_payment_txs` uniqueness, reconciliation job, boot-time `decimals()` assertion. → Backend §10.

**L3. "Subscriptions" assumed recurring billing.** Not available. Fix: prepaid passes with stacking, upgrade conversion, grace; in-app reminders only. → General §12, Backend §11.

**L4. Cross-channel identity linking undefined.** MiniPay EOA and web smart account are different addresses; MiniPay can't sign; two independent Players with ledgers can't be silently merged.
Fix: link code + proof transaction from MiniPay; refuse when both sides have activity (merge out of scope). → General §6.5, Backend §6.5.

**L5. Daily puzzle answers predictable.** "Deterministic for the date" + a public word list = anyone can compute tomorrow's answer.
Fix: CSPRNG pre-generated schedule stored server-side; only `owner` admin can view upcoming. → General §7.2.

**L6. Multiplayer breaks when you run more than one server.** In-process timers die on restart/deploy; two nodes processing guesses for one match race.
Fix: row-lock per match mutation, sequence numbers, BullMQ delayed jobs for countdown/deadline, Redis adapter, resync snapshots. → Backend §8.

**L7. Refunds after gems are spent.** v1.0 promises refunds and an immutable ledger but no policy for spent gems → negative balances or free cosmetics.
Fix: refund only if purchased bucket covers it; otherwise finance decision; refunds of stablecoins executed from Safe. → Backend §10, D-11.

**L8. No home for admin operations.** v1.0 lists many admin duties but none of the four repos owns an admin UI or admin identity.
Fix: separate admin identity + `/v1/admin` + `adminApp/`; CLI seeds until then. → PRD 06.

## High

**L9. Sybil farming of gems.** MiniPay wallets are free to create; private rooms let one person play two accounts against each other for win rewards.
Fix: per-period caps on all earn rules, per-opponent-pair caps, minimum match duration, no reward if opponent made no guesses, earned gems never convertible. → Backend §9.

**L10. Relayer gas drain.** Every attestation costs your relayer a network fee; sybil accounts can farm attestation-eligible achievements.
Fix: attestations off at launch, opt-in, eligibility (verified wallet or account age), daily budget cap, batching, pause. → General §13, Backend §12.

**L11. Public linkage of wallet ↔ gameplay.** Publishing achievements against a wallet exposes that wallet's whole financial history to anyone who sees the profile.
Fix: keyed `playerRef` pseudonym; wallet included only with explicit consent; `PlayerRegistry` dropped. → Contracts §5.

**L12. Answer leakage channels not covered.** CDN caching of `/challenges/today`, DTOs accidentally including `answer`, practice serving today's daily word, socket broadcasting opponent feedback colours, public source maps.
Fix: `no-store`, DTO tests scanning for `answer`, practice exclusion window, progress events without letters/colours, no public source maps. → Backend §5.3, §7, §8; MiniPay §5.

**L13. `POST /economy/spend` is a generic spend endpoint.** Lets a client spend gems against arbitrary references; hard to audit.
Fix: item-specific purchase endpoints only. → Backend §5.5.

**L14. Treasury and relayer key roles not separated.** If the relayer (hot key) were the treasury, a backend compromise drains revenue.
Fix: treasury = Safe multisig; relayer holds only `ATTESTER_ROLE`; KMS signing. → Backend §13, Contracts §8.

**L15. MiniPay listing requirements missing.** Exact dependency versions, `ignore-scripts=true`, 7-day release age, lockfile, network manifest, PageSpeed score, in-app ToS/Privacy/Support, verified contracts with sample tx links, 24-hour critical-fix SLA, no connect button, "network fee" wording.
Fix: → MiniPay PRD §1, §13; Implementation M1-1, M10.

**L16. ethers.js / outdated network assumptions.** MiniPay's fee-abstraction transactions are not supported by ethers.js; Alfajores is retired.
Fix: viem only (lint rule); Celo Sepolia 11142220. → General C9–C10.

**L17. User-generated content risk.** Nicknames like "MiniPay Support" enable scams; bios can carry phone numbers/links; avatar uploads bring moderation and illegal-content obligations.
Fix: blocklist + confusables, no URLs/phones in bio, report flow, avatars from presets only. → Backend §5.2, D-10.

**L18. Session/cookie behaviour inside MiniPay webview unknown.** If httpOnly cookies don't persist across app restarts, every reopen triggers a proof transaction.
Fix: verify on devices in M3-8; if storage is lost, revisit D-01 with MiniPay team before launch.

## Medium

**L19. Timezone of "daily" and streaks undefined.** Fix: global UTC day (D-07), server-provided `nextResetAt`.

**L20. Head-to-head rules undefined.** Capacity, timer, tie-break, disconnect, what opponents see. Fix: defaults in General §7.3 as config.

**L21. Entitlement edge cases.** Price changes for existing subscribers, upgrade/downgrade, what happens to premium cosmetics at expiry, limit counters under concurrency. Fix: plan versioning, conversion formula, subscription-sourced items, atomic counters. → Backend §11.

**L22. Chain operations.** Reorgs, RPC outages, stuck relayer txs, indexer gaps. Fix: confirmations, fallback RPC, reorg rewind, tx monitor, chain-independent gameplay. → Backend §13.

**L23. Ledger "immutable" only by convention.** Fix: DB triggers, CHECK constraints, invariant job, bigint amounts. → Backend §4.4.

**L24. Word list licensing and trade dress.** Using another game's curated answer list or copying a well-known game's exact look invites takedowns. Fix: licensed/public-domain source with recorded licence (D-08); own visual design.

**L25. Legal & consumer rules.** EU users (MiniPay is available across the EU) have withdrawal rights for digital content unless they expressly waive them at purchase; VAT on digital services; minimum age; virtual currency disclosures (no cash value). Fix: legal review in M10-7; checkout copy with express-consent checkbox where required; D-16, D-17. Get local advice for each launch market.

**L26. Data protection lifecycle.** No export/deletion flow, retention schedule or consent records in v1.0 APIs; deletion vs immutable ledger and on-chain data conflict. Fix: export/delete endpoints, anonymize player while keeping ledger, nothing personal on-chain. → Backend §5.2, §14.

**L27. Notifications don't exist.** MiniPay has no push and you don't collect email, so renewal reminders, rematch invites and "your daily is ready" only reach users in-app. Expect lower renewal; plan in-app banners and share-link loops.

**L28. Client/server version skew.** Mini App bundles can be cached; breaking API changes will break live users. Fix: `/v1` prefix, additive changes, `MAINTENANCE` + minimum client version flag in `/me`.

**L29. Leaderboards/rankings mentioned but unspecified.** The persona table promises rankings; global leaderboards need anti-cheat (multi-account daily brute force). Fix: deferred to Phase 2; only personal stats in MVP.

**L30. Localization.** Target markets (West/East Africa, EU) need French/Swahili/Portuguese UI and possibly word lists per language. Fix: i18n-ready strings now; word lists per `(game, language)` in schema.

**L31. Testing reality.** MiniPay can't run in an emulator and CI can't run MiniPay. Fix: adapter mocks for CI + scripted manual device QA per milestone (M3-8).

**L32. `isMiniPay` is spoofable.** Fix: UX hint only; never used for authorization.

**L33. Provider lock-in on web.** Switching embedded-wallet provider changes addresses. Fix: Player ID is primary; wallets are linkable/unlinkable records; adapter interface.

**L34. Gas on web.** Embedded smart accounts start empty. Fix: paymaster restricted to allowlisted contracts/methods and allowed domains; or card rail.
