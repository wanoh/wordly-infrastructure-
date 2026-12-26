# Wordplay — General Product Requirements (v1.1)

Version 1.1 · 2 December 2026 · Status: **Build baseline** (supersedes v1.0)
Owner: Product owner (Zukhanye) · Consumers: all workspaces, coding agents

This is the authoritative product baseline. Component PRDs (`01`–`05`) refine it per workspace. When two documents disagree, this one wins, except where a component PRD is more specific and does not contradict it.

---

## 0. What changed from v1.0 (read first)

| # | Change | Why |
|---|---|---|
| C1 | MiniPay authentication redesigned (§6.3). No message signing; device credential + optional on-chain wallet proof. | MiniPay forbids asking users to sign a message to access or authenticate, and auto-connects with no sign-in step. v1.0's "supported identity/session verification mechanism" does not exist as documented. |
| C2 | Payment rail defined for MiniPay (§11): one-time stablecoin transfer (USDm / USDC / USD₮) to a treasury Safe, verified on-chain by the backend. | v1.0 left the payment rail open; nothing can be built without it. MiniPay has no in-app purchase rail and no recurring debit. |
| C3 | Subscriptions are **prepaid passes** (30-day default) renewed by explicit user action. | Recurring wallet debits are not available. |
| C4 | `POST /economy/spend` (generic spend) replaced by item-specific purchase endpoints. | A generic spend endpoint is an abuse surface. |
| C5 | New `WalletProof` contract (tiny, stateless) added to contract scope, conditional on Decision D-01. | Needed to prove wallet control without message signing. |
| C6 | Daily puzzles are pre-scheduled with a CSPRNG, not derived from the date. | Date-derived selection with a public word list makes answers predictable. |
| C7 | Avatars are preset/cosmetic images only in MVP; no uploads. | Removes upload moderation, storage and abuse scope. |
| C8 | Added `shared/` packages and an `adminApp/` workspace (M9). | Admin operations had no home in v1.0. |
| C9 | Testnet is **Celo Sepolia (chain 11142220)**; mainnet **42220**. Alfajores is retired. | Network change. |
| C10 | viem is the only EVM client library (no ethers.js). | MiniPay fee-abstraction transactions are not supported by ethers.js. |
| C11 | Decision register (§19) with defaults. Agents build defaults behind configuration; blocking items are marked. | v1.0 open decisions blocked implementation. |

---

## 1. Product summary

Wordplay is a MiniPay-first, wallet-enabled, multiplayer word-game platform: daily and unlimited word puzzles, private-room head-to-head play, an off-chain gem economy, three subscription tiers, cosmetic achievements and narrowly scoped Celo contracts. A conventional web app is a secondary channel.

## 2. Goals

1. Ship a polished MiniPay Mini App that passes MiniPay listing review.
2. One reusable, framework-independent game engine for daily, practice and multiplayer.
3. Landing page renders before any wallet code runs; gameplay requires a wallet-linked player.
4. Internal immutable Player ID is the primary key; wallets are linked credentials.
5. Revenue via gem packs, cosmetics and subscription passes; never pay-to-win.
6. Blockchain only where it adds verifiability; gameplay never waits on chain.

## 3. Principles (normative)

- **P1 Gameplay-first.** No guess, match or room operation waits on a chain confirmation.
- **P2 Server authority.** Backend owns answers, validation, attempts, timers, results, rewards, balances, purchases, entitlements.
- **P3 Privacy by design.** Minimal profile; nothing personal on-chain; on-chain publication of achievements is opt-in.
- **P4 Fair competition.** Payments and tiers never change evaluation, attempts, time, hints or information.
- **P5 Provider independence.** Wallet, identity and payment providers sit behind adapters.
- **P6 Transparent monetization.** Prices, pass duration, renewal (manual), refunds are disclosed before payment.
- **P7 Config over code.** Prices, limits, rules, timers, token lists, contract addresses and deeplinks are configuration, never hardcoded in clients.

## 4. Personas

| Persona | Needs | Capabilities |
|---|---|---|
| Casual player | Quick daily play, no friction | Daily challenge, practice, basic profile |
| Competitive player | Fair matches, progress | Head-to-head, statistics, match history |
| Social player | Play with friends | Private rooms, invite links/codes, public profile |
| Customizer | Self-expression | Gems, cosmetics, themes, frames |
| Subscriber | More content, convenience | Pass entitlements, expanded modes, analytics |

## 5. Channels

| Channel | Role | Wallet | Entry |
|---|---|---|---|
| MiniPay Mini App (`miniPayApp/`) | Primary | MiniPay injected EOA (auto-connect, no connect button) | Landing renders first; wallet connects silently in background |
| WebApp (`webApp/`) | Secondary | Embedded smart account via social login (default provider Privy, D-05) | Landing first; Sign in → social auth → smart account |
| Backend (`backend/`) | Shared services | Verifies identity, owns all state | — |
| Contracts (`smartContracts/`) | Celo records | Relayer (attestations), user (WalletProof) | — |
| Admin (`adminApp/`) | Operations | Separate admin identity, no wallet | M9 |

## 6. Identity, onboarding, profile

### 6.1 Model
- `Player` (UUID v7, immutable) is the root. Linked: `AuthIdentity` (provider + subject), `Wallet` (chainId + address, type, verification level), `Device` (MiniPay device credential), `Session`.
- A wallet address is never a primary key and never proves identity on its own.
- Every wallet has a **verification level**: `asserted` (client-reported, MiniPay only), `provider_verified` (web: confirmed via the identity provider's server API), `onchain_verified` (address sent a transaction we bound to a challenge or an order).

### 6.2 Onboarding flow (both channels)
1. Visitor sees public landing, game descriptions, plan comparison. No wallet code blocks first paint.
2. Play / protected action → channel-specific wallet step (6.3 / 6.4).
3. Backend creates or resolves Player and issues a session.
4. First-run: accept Terms + Privacy (versioned consent), choose nickname; optional bio (≤160 chars), preset avatar, language, country/region (optional), visibility.
5. Dashboard.

### 6.3 MiniPay authentication (Decision D-01, default)
MiniPay rules: auto-connect, no connect button, **do not ask the user to sign a message to access or authenticate**. Therefore:
1. Client reads the connected address from the injected provider and calls `POST /v1/auth/minipay/session` with `{address, chainId}` plus the device credential cookie if present.
2. **New address (no Player):** create Player + Wallet(`asserted`) + Device; set a long-lived, httpOnly device credential cookie (256-bit random, stored hashed). Session issued.
3. **Known address + valid device credential:** session issued.
4. **Known address, no/invalid device credential:** session is **not** issued for that Player. Client must complete **wallet proof**: backend issues a 32-byte challenge; the user sends one transaction `WalletProof.prove(challenge)` (sub-cent network fee in stablecoin); backend verifies the `Proved(account, challenge)` event, marks wallet `onchain_verified`, registers the device. Copy: "Confirm it's you — this costs a tiny network fee."
5. Any confirmed purchase transaction from the wallet also upgrades it to `onchain_verified`.
6. When a wallet becomes `onchain_verified`, devices that were only `asserted` and created **before** that proof by a different device are revoked if a conflict is flagged (squatting defence, see Backend PRD §6.4).
7. `window.ethereum.isMiniPay` is a UX hint only, never a security signal.

**BLOCKING:** before M3 exit, confirm with the MiniPay team whether a verifiable session/identity mechanism exists. If yes, implement it as a second `MiniPayAuthStrategy` and keep the proof flow for recovery.

### 6.4 Web authentication
Social login (Google, Apple, email OTP — configurable) via the identity provider; provider provisions an embedded signer and a smart account on Celo. Backend verifies the provider access token server-side (JWKS / verification key) and fetches the user's linked smart-account address from the provider's server API. Wallet level = `provider_verified`.

### 6.5 Cross-channel linking (D-12)
Web user starts linking → backend issues a one-time link code (10 min) and a MiniPay deeplink/QR → user opens Mini App, which calls `link/claim` → wallet proof transaction from the MiniPay wallet with the link challenge → MiniPay wallet attached to the web Player. If the MiniPay address already belongs to a Player with any activity, linking is refused in MVP ("merge accounts" is out of scope). The reverse direction (MiniPay first, then web) uses the same mechanism initiated from web.

### 6.6 Profile scope
Player ID, public handle (generated, URL-safe), nickname (3–20 chars, unique case-insensitive after normalization), bio (≤160 chars, no URLs/phone numbers), avatar (preset or owned cosmetic), optional country/region, language, visibility (`public` | `private`), timestamps, linked wallets. Never: legal name, DOB, ID documents, precise location, biometrics, phone, email (web email lives only at the identity provider unless needed for receipts — D-03).

## 7. Game catalogue

| Game / mode | Description | Release |
|---|---|---|
| Classic-5 Daily | One shared puzzle per UTC day, 5 letters, 6 attempts | MVP |
| Classic-5 Practice | Unlimited random puzzles (Explorer: daily cap) | MVP |
| Private Rooms | Create/join by 6-char code or invite link | MVP |
| Head-to-Head | 2 players, same secret word, simultaneous | MVP |
| Variant lengths (4/6/7) | Expanded formats (Plus+) | Phase 2 |
| Multiplayer Arena | 3–8 players timed | Phase 2 |
| Word Scramble | Rearrange letters | Phase 2 |

### 7.1 Evaluation (normative)
- Input normalized to NFC, uppercased, A–Z only for English MVP; length must equal word length; must be in the allowed-guess list.
- Two-pass duplicate-letter algorithm: pass 1 marks exact matches `correct` and decrements remaining letter counts; pass 2 marks `present` only while the letter's remaining count > 0, else `absent`.
- Deterministic, pure, 100% unit-tested with a duplicate-letter table (e.g. answer `ABBEY`, guess `BABES`).
- Accessibility: feedback never colour-only; high-contrast/colour-blind palette.

### 7.2 Daily challenge
- One global puzzle per `puzzle_date` in the configured timezone (default **UTC**, D-07).
- Schedule pre-generated (≥ 60 days ahead) from the answer list by a CSPRNG shuffle; no repeats within a cycle; stored server-side; never derivable from the date.
- One daily session per Player per puzzle date (DB-enforced).
- Practice never serves any word scheduled for the past 1 or next 7 daily dates.

### 7.3 Head-to-head defaults (D-06, server config)
2 players · same answer · 6 attempts · 5-minute deadline · ranking key: solved ↓, attempts ↑, server-received solve time ↑ · opponent sees only attempt count and solved status (no letters, no colours) · disconnect grace 60 s, match timer keeps running · match ends when all players finished or deadline · answer revealed to both at end · rematch creates a new match in the same room.

## 8. Multiplayer requirements
Create, join, leave, close rooms; invite link (128-bit token) and short code (6 chars from an unambiguous 30-char alphabet, rate-limited); Socket.IO with server authority, per-event sequence numbers, resync on reconnect; deadlines via a durable job queue, not in-process timers; match state transitions persisted; answer never sent before match end.

## 9. Gems (off-chain virtual currency)
- Not crypto, not transferable, no cash-out, not an ERC-20.
- Buckets: `purchased`, `earned`, `promo`. Spend order: promo → earned → purchased (D-11).
- Earn: daily challenge completion, streak milestones, achievements, capped H2H wins, promotions. All earn rules have per-period caps.
- Spend: cosmetics and approved non-competitive content only.
- Immutable double-entry-style ledger, idempotency keys, atomic balance projection, DB-level immutability.
- Refund of a gem pack is allowed only if the purchased gems are unspent (D-11); otherwise support review.

## 10. Cosmetics
Categories: avatar, profile frame, tile skin, keyboard theme, badge, room theme. Items: SKU, category, price in gems, min tier, availability window, active flag, preview asset. Ownership server-side; equip checks ownership and tier. Subscription-sourced items (granted by a pass) are usable only while the pass is active; items bought with gems are permanent.

## 11. Payments (D-02, D-03)

### 11.1 MiniPay (default rail)
- Accepted tokens: USDm, USDC, USD₮ on Celo — addresses and decimals from configuration per chain; decimals asserted against `decimals()` at backend boot (USDC/USD₮ = 6 on mainnet; testnet values differ).
- Flow: create order (backend quotes `amountUnits`, token, treasury, expiry 15 min) → client sends ERC-20 `transfer(treasury, amountUnits)` through MiniPay → client posts `txHash` immediately → backend verifies receipt: success, chain, token contract, `Transfer.from == player wallet`, `to == treasury`, `value >= amountUnits`, tx not previously used, confirmations ≥ N (config, default 3) → fulfill once (idempotent).
- Reconciliation job matches orphan transfers (client crashed before posting hash) by from + token + amount + window; ambiguous matches go to manual review.
- Treasury is a Safe multisig, never the relayer key.
- UI says "network fee", never "gas"; insufficient balance → MiniPay Add Cash deeplink from configuration.

### 11.2 Web (D-03, open)
Default: card checkout through a PSP / merchant of record, webhooks verified and idempotent. WebApp may launch with paid features disabled until D-03 is approved; stablecoin payment from a funded smart account is allowed with sponsored gas.

## 12. Subscriptions (D-04)

| Capability | Explorer (Free) | Plus | Champion |
|---|---|---|---|
| Daily challenge | ✓ | ✓ | ✓ |
| Practice | `practice.daily_limit` (default 10) | Unlimited | Unlimited |
| Join private rooms | ✓ | ✓ | ✓ |
| Create private rooms | `rooms.create_daily_limit` (default 3) | ✓ | ✓ |
| Statistics | Basic | Advanced | Advanced + expanded |
| Game formats | Core | Expanded | All eligible |
| Match history window | 30 days | 365 days | 365 days |
| Cosmetics | Standard | + Plus collection | + Premium collections |
| Room customization | Basic | Expanded | Advanced |

- Plans are data-driven and versioned (`plan_versions`); a purchased pass keeps its plan version's features for its term even if prices/features change.
- Pass = one-time payment for `period_days` (default 30). Renewal = user buys again; new period starts at current end (stacking, max 3 periods ahead).
- Upgrade (Plus → Champion): immediate; remaining Plus value converts to Champion days pro rata by price. Downgrade: takes effect at period end.
- States: `pending → active → grace (default 3 days, entitlements kept) → expired`; `refunded`; `cancelled` = user opted out of reminders (prepaid pass still runs to end).
- Reminders are in-app only (MiniPay has no push; no email collected).

## 13. Achievements
Cosmetic only. Conditions evaluated server-side from authoritative records. Optional on-chain attestation for achievements flagged `onchain_eligible`, only for players who opted in, only for `onchain_verified` wallets or players older than N days (config), with a daily relayer budget. Launch default: on-chain attestations **off** (D-09).

## 14. Blockchain scope
On-chain: `AchievementRegistry` (attestations, pseudonymous), `WalletProof` (auth proof, conditional on D-01), `SeasonRegistry` (Phase 2). Off-chain: gameplay, guesses, answers, profiles, gems, purchases ledger, inventory, subscriptions. On-chain subject is a keyed pseudonym `playerRef = HMAC-SHA256(PLAYER_REF_SECRET, playerId)`; wallet address is included only with the player's explicit opt-in.

## 15. Admin & operations (adminApp, M9)
Word lists and daily schedule; game config; gem products; cosmetics; plans and plan versions; feature flags; ledger inspection and admin adjustments (dual-approval above a threshold); orders, refunds, reconciliation queue; subscription lifecycle; moderation queue (nicknames, bios, reports); match integrity review; contract registry, relayer balance and attestation queue; audit log viewer. Admin identity is separate from player identity, MFA required, every action audited.

## 16. Metrics
Activation (wallet session + first game start), D1/D7/D30 retention, games per active player, multiplayer conversion, subscription conversion, gem purchase conversion, purchase reliability (fulfilled / submitted), match completion rate, Mini App performance (LCP, JS errors, wallet-connect success), wallet-proof completion rate, relayer spend. Analytics events are first-party, pseudonymous, documented in `shared/schemas/analytics`.

## 17. Non-functional requirements
- MiniPay: HTTPS, 360×640 minimum viewport, touch targets ≥ 44×44 px, PageSpeed mobile score reported (target ≥ 90), auto-connect, graceful wallet errors.
- Latency: guess round-trip p95 < 300 ms (same region); socket broadcast p95 < 250 ms.
- Availability target 99.5% for API; chain/RPC outage must not stop play or gem spending.
- Supply chain (all workspaces): exact dependency versions, committed lockfile, frozen installs in CI, `ignore-scripts=true`, minimum release age 7 days for new package versions.
- Security: server-side authz on every state change, schema validation in and out, rate limits, audit logs, secrets in a manager, no secrets in clients.
- Accessibility: WCAG 2.2 AA targets, keyboard play on web, colour-independent feedback.
- Privacy: data minimization, versioned consents, retention schedule, export and deletion flows.
- i18n-ready UI strings (English MVP; French and Swahili candidates Phase 2).

## 18. Release plan

| Milestone | Scope | Exit criteria |
|---|---|---|
| M0 Decisions & spikes | D-01 confirmation request, payment spike on Celo Sepolia, provider check (D-05) | Spikes documented; blocking decisions answered or defaults accepted |
| M1 Foundation | Monorepo, shared packages, DB, CI, envs | All workspaces build/test in CI; migrations run |
| M2 Core backend + engine | Identity, profiles, engine, daily/practice API | Engine 100% branch coverage; API contract tests pass |
| M3 MiniPay MVP | Landing, auto-connect, auth, onboarding, daily/practice | Tested on physical device in MiniPay Developer Mode on Celo Sepolia |
| M4 Multiplayer | Rooms, H2H, reconnect, multi-node | 2 clients complete matches across 2 backend nodes with reconnect |
| M5 Economy & payments | Ledger, rewards, cosmetics, MiniPay payments | No duplicate credit/debit under concurrency tests; reconciliation tested |
| M6 Subscriptions | Plans, passes, entitlements | Gating and lifecycle tests pass |
| M7 Contracts | WalletProof, AchievementRegistry, indexer, relayer | Testnet deploy, verified source, tests, access-control review |
| M8 WebApp | Social login, smart account, linking | Cross-channel linking works end-to-end |
| M9 Admin | adminApp + admin API | All §15 operations available and audited |
| M10 Production | Security review, perf, legal pages, MiniPay submission | Checklist signed off; listing submitted |

## 19. Decision register
Agents implement the **default** behind configuration or an adapter. Items marked BLOCKING need product-owner confirmation before the named milestone exits.

| ID | Decision | Default | Status |
|---|---|---|---|
| D-01 | MiniPay auth | Device credential + WalletProof tx (§6.3) | BLOCKING M3: confirm with MiniPay team |
| D-02 | MiniPay payment rail | Direct ERC-20 transfer to treasury Safe + txHash verification | Default accepted unless changed before M5 |
| D-03 | Web payment rail | Card PSP / merchant of record; paid features off on web until chosen | BLOCKING M8 (paid web only) |
| D-04 | Subscription model & prices | 30-day prepaid passes; prices config | Decided 2026-12-26: Plus $1.99, Champion $3.99 per 30 days (plan versions v2) |
| D-05 | Embedded wallet provider | Privy + smart wallets on Celo with own bundler/paymaster | BLOCKING M8: verify Celo support |
| D-06 | H2H rules | §7.3 | Default |
| D-07 | Daily reset timezone | UTC | Default |
| D-08 | Word lists | English, 5-letter, permissively licensed source + curated answers | BLOCKING M3: license recorded |
| D-09 | On-chain attestations at launch | Off; enable post-launch | Default |
| D-10 | Avatars | Presets/cosmetics only | Default |
| D-11 | Gem spend order & refunds | promo→earned→purchased; refund only if unspent | Default |
| D-12 | Account linking/merge | Link only if target side has no activity | Default |
| D-13 | Admin UI | `adminApp/` workspace (M9); CLI seeds before | Default |
| D-14 | Hosting | Containers + managed Postgres 16+ + managed Redis; frontends on edge host | BLOCKING M10 |
| D-15 | Explorer limits | practice 10/day, rooms 3/day, history 30 d | Default (config) |
| D-16 | Minimum age | 16+ to play, 18+ to purchase (legal review) | BLOCKING M10 |
| D-17 | Brand/legal entity shown in app | Operator entity name on landing + ToS | BLOCKING M10 |

## 20. Out of scope (initial release)
Transferable gem token or cash redemption; paid entry, wagering, gambling, prize pools; random paid rewards (loot boxes); on-chain guesses, profiles or full match histories; NFT marketplace; tournament prize distribution; avatar uploads; account merge; push/email notifications; public global leaderboards (Phase 2 — needs anti-cheat design).
