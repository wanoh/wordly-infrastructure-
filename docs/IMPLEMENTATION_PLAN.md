# Wordplay — Implementation Plan (v1.1)

For: coding agent (Claude in VS Code) + product owner. Read with `docs/PRD/*` and `CLAUDE.md`.

How to use: work milestone by milestone, task by task. Each task lists **files**, **steps**, and **done when**. Do not start a task until its dependencies are done. Do not mark a task done until its tests pass in CI. When a task hits a `BLOCKING` decision, build the documented default behind config/adapter and add a line to `docs/DECISIONS_LOG.md`.

Legend: `[BE]` backend · `[MP]` miniPayApp · `[WEB]` webApp · `[SC]` smartContracts · `[SH]` shared · `[ADM]` adminApp · `[OPS]` infra/CI · `[PO]` product-owner action

---

## M0 — Decisions & spikes (1 week, parallel with M1)

| ID | Task | Done when |
|---|---|---|
| M0-1 [PO] | Email MiniPay developer support: "Is there a verifiable session/identity mechanism for backend auth, given message signing is disallowed? Is a one-off on-chain proof tx acceptable for new devices? Does the webview persist httpOnly cookies across app restarts on Android and iOS?" | Answer recorded in `DECISIONS_LOG.md` (D-01) |
| M0-2 [PO] | Approve or change defaults D-02, D-06, D-07, D-09–D-13, D-15 | Logged |
| M0-3 [PO] | Pick word-list source with licence (D-08); give curated answer list (≥ 1 500 words) and allowed list | Files + licence text in `backend/data/words/` |
| M0-4 [SC+BE] | Spike: on Celo Sepolia, from a MiniPay test wallet send USDC/USD₮/USDm `transfer` and a contract call with `feeCurrency`; parse receipt with viem; record tx type, fee currency, decimals, confirmation times | `docs/spikes/minipay-payments.md` with tx hashes |
| M0-5 [WEB] | Spike: Privy (or chosen provider) smart account on Celo Sepolia, sponsored tx via own bundler/paymaster; server-side token verification + wallet lookup | `docs/spikes/web-identity.md`; D-05 updated |
| M0-6 [PO] | Register domains: `wordplay.<tld>` (landing/web), `mini.` (Mini App), `api.`, `admin.` — same registrable domain for cookie sharing | DNS ready |

---

## M1 — Foundation (1–1.5 weeks)

### M1-1 [OPS] Monorepo bootstrap
Files: `package.json`, `pnpm-workspace.yaml`, `.npmrc`, `turbo.json`, `.nvmrc`, `.editorconfig`, `.gitignore`, `README.md`, `CLAUDE.md`, `docs/DECISIONS_LOG.md`.
Steps:
1. pnpm workspaces: `backend`, `miniPayApp`, `webApp`, `adminApp`, `smartContracts`, `shared/*`.
2. `.npmrc`: `save-exact=true`, `ignore-scripts=true`, `engine-strict=true`. In `pnpm-workspace.yaml` set `minimumReleaseAge: 10080` (7 days, minutes). If a dependency truly needs an install script, document it in `docs/DEPENDENCY_EXCEPTIONS.md` and run it explicitly in CI.
3. Turborepo pipelines: `build`, `typecheck`, `lint`, `test`, `test:integration`, `dev`.
4. Root scripts: `pnpm dev` (compose up + backend + miniPayApp), `pnpm check` (typecheck+lint+test).
Done when: `pnpm install --frozen-lockfile && pnpm check` passes on a clean clone.

### M1-2 [SH] `shared/config`
tsconfig bases (`strict`, `noUncheckedIndexedAccess`, `exactOptionalPropertyTypes`), ESLint flat config (incl. rule banning `ethers`, `signMessage`, `signTypedData` imports/usages in `miniPayApp`), Prettier, Vitest preset. Done when every workspace extends them.

### M1-3 [OPS] Local infrastructure
`docker-compose.yml`: Postgres 16, Redis 7 (with healthchecks). `.env.example` per workspace. Done when `pnpm dev` starts infra and backend `/health/ready` returns 200.

### M1-4 [SH] `shared/schemas` skeleton
Error codes, feature keys, envelope types, common primitives (`Address`, `Hex`, `Uuid`, `DecimalString`, `TileFeedback`), `WalletAdapter` interface. Done when types build and are imported by backend and miniPayApp.

### M1-5 [SH] `shared/game-engine` (full)
`normalize`, `evaluate`, `createSession`, `applyGuess`, `isWin`, `rankPlayers`, `formatShareText`. Tests: duplicate-letter table (≥ 25 cases), property tests (fast-check), state machine transitions. Done when 100% branch coverage.

### M1-6 [BE] Backend skeleton
Express 5 app, config loader (zod; fail fast), pino + request IDs, helmet/cors/cookies, error envelope, health routes, Drizzle setup + first migration (players, profiles, auth_identities, wallets, devices, sessions, consents, feature_flags, audit_logs, idempotency_records), Testcontainers test harness, OpenAPI generation. Done when integration test boots app against containers.

### M1-7 [SC] Contracts skeleton
Hardhat 3 + viem toolbox, networks (hardhat, celoSepolia 11142220, celo 42220), verify config (Etherscan v2 / Celoscan + Blockscout), Slither config, `export-artifacts` script writing to `shared/contracts`. Done when an empty test passes and export produces a manifest.

### M1-8 [OPS] CI
GitHub Actions: install (frozen), `pnpm check`, integration tests with service containers, Slither for contracts, build all apps, artifact-drift check for `shared/contracts`, dependency audit, secret scan. Branch protection on `main`. Done when PRs run all checks < 15 min.

### M1-9 [OPS] Environments
Staging (Celo Sepolia) and production (Celo mainnet) definitions; secret manager entries; deploy pipeline for backend (container) and frontends. Done when staging backend + miniPayApp deploy from `main`.

---

## M2 — Core backend + engine integration (2 weeks)

### M2-1 [BE] Sessions & auth middleware
Opaque tokens (hash stored), `wp_session`, `wp_csrf`, sliding expiry, `requireAuth`, CSRF + Origin check, logout. Tests: expired, revoked, CSRF missing, wrong origin.

### M2-2 [BE] MiniPay auth strategy (D-01 default)
`POST /auth/minipay/session`, device credential issue/verify (peppered hash, constant-time), `PROOF_REQUIRED`, challenge endpoints (proof completion stub until M7-1 deploys `WalletProof`; on staging deploy WalletProof early — see M3-0). Rate limits. Tests: acceptance §15.1 of Backend PRD.

### M2-3 [BE] Profiles
GET/PATCH profile, public profile by handle, nickname normalization + blocklist + confusables, bio filters, consent recording, report endpoint. Tests incl. unicode edge cases.

### M2-4 [BE] Words & daily schedule
Tables (games, word_lists, words, daily_challenges); CLI `words:import` (checksum + licence), `schedule:generate` (CSPRNG, no repeats within 365 days); in-memory word sets; `GET /games`, `GET /challenges/today`.

### M2-5 [BE] Game sessions & guesses
`POST /sessions` (daily uniqueness, practice limit via usage counter), `GET /sessions/:id`, `GET /sessions/active`, `POST /sessions/:id/guesses` (row lock, clientGuessId idempotency, word-list check not consuming attempts), stats projection, streaks (UTC). DTO mappers with "no answer unless finished" tests.

### M2-6 [BE] Entitlements (read path)
Plans/versions/features tables + `seed:plans` (Explorer/Plus/Champion with defaults D-15), `entitlements()` service + cache, `requireFeature`, `consumeLimit`. (Purchases come in M6.)

### M2-7 [SH] `shared/api-client`
Typed client generated from schemas; cookie credentials; CSRF header; idempotency helper; response validation; error mapping. Tests with MSW.

Done (milestone): Backend acceptance items 1, 3, 4, 5 pass; OpenAPI published on staging.

---

## M3 — MiniPay MVP (2–3 weeks)

### M3-0 [SC] Early `WalletProof` on Celo Sepolia
Implement + test + deploy + verify `WalletProof` (spec 04 §4.1). Export address. Backend proof verification (receipt + log decode) completes M2-2.

### M3-1 [MP] App skeleton
Next.js, Tailwind preset from `shared/ui`, routes from PRD 02 §4 as stubs, `next-intl`, CSP, error boundary, analytics stub. Static landing with zero wallet code (bundle analyzer gate in CI).

### M3-2 [SH] `shared/ui` v1
Tokens, Board, Tile (with colour-blind patterns), Keyboard, Countdown, Sheet, Toast, Button (≥ 44 px), PlanCard.

### M3-3 [MP] Wallet adapter + auth state machine
Dynamic import after first paint; Wagmi v3 injected connector; auto-connect; chain check; session call; `proof_required` flow with `WalletProof.prove`; account/chain change handling; `/unsupported`.

### M3-4 [MP] Onboarding & profile
Consents, nickname (live validation), bio, preset avatar picker, language, visibility; settings page (edit, logout).

### M3-5 [MP] Daily + practice
Game screens per PRD 02 §5; results sheet; share text; remaining practice count; streak display.

### M3-6 [MP] Home dashboard
Daily card, practice CTA, plan badge, gem balance placeholder, recent results.

### M3-7 [PO+MP] Legal & support pages
Terms, Privacy (states wallet addresses/txs are public, what data is kept, retention, deletion), Support link (Telegram/WhatsApp/email). Operator entity name shown.

### M3-8 [MP] Device QA
Physical Android + iOS device, MiniPay Developer Mode, testnet on, HTTPS tunnel. Checklist: first run, reload, background/restore, kill + reopen (cookie persistence!), new device proof, network mismatch, offline. Record results in `miniPayApp/QA.md`.

Done (milestone): MINI-001…006, 011 pass on device; D-01 BLOCKING answered.

---

## M4 — Multiplayer (2 weeks)

### M4-1 [BE] Rooms
Tables; create (limit), join by code (rate limit + lockout) or invite token, leave, close, expiry job (rooms idle 30 min → expired).

### M4-2 [BE] Socket server
Socket.IO with cookie auth, Redis adapter, envelope + seq, acks, per-socket rate limit, presence TTL.

### M4-3 [BE] Match engine service
Start (host, room full, all ready), countdown + deadline BullMQ jobs, guess handling with `FOR UPDATE` + seq increment + match_events, progress broadcast (no letters), completion + ranking (D-06), answer reveal, rematch. Disconnect grace.

### M4-4 [BE] Multi-node test
Two API processes + Redis in integration test; scripted clients; reconnection mid-match; deadline expiry with both idle; duplicate `clientGuessId`; stale seq ignored.

### M4-5 [MP] Rooms & match UI
Lobby, share sheet, match screen, opponent strip, resync logic, backgrounding.

Done: Backend acceptance item 6; MINI-007 on two physical devices.

---

## M5 — Economy, cosmetics, MiniPay payments (2–3 weeks)

### M5-1 [BE] Ledger
Tables + immutability trigger + CHECK constraints; `ledger.post`, `ledger.spend`; nightly invariant job; concurrency tests (acceptance item 7).

### M5-2 [BE] Rewards
`reward_rules` seed (daily completion, streak 3/7/30, H2H win capped), claim uniqueness per period, anti-collusion rules (Backend PRD §9).

### M5-3 [BE] Cosmetics & inventory
Catalogue seed, buy with gems (spend + grant atomic, idempotent), equip with ownership + tier check, subscription-sourced items unequip job.

### M5-4 [BE] Payment options & orders
`PAYMENT_TOKENS_JSON` per chain; boot-time `decimals()`/`symbol()` assertion; `GET /payments/options`; `POST /purchases` (quote `amount_units` = `price_minor × 10^(decimals-2)`, treasury, expiry); `submit`; `GET`.

### M5-5 [BE] Verification + reconciliation jobs
Exactly per Backend PRD §10, incl. `used_payment_txs`, under/over-payment handling, late payment → review, wallet `onchain_verified` upgrade. Tests with a local chain fixture (Hardhat node + mock ERC-20s at 6 and 18 decimals) and recorded Sepolia receipts from M0-4.

### M5-6 [BE] Refund flow (backend side)
Refund request → approve (finance) → `refund_reversal` → record external refund tx.

### M5-7 [MP] Shop + checkout
Gem packs, cosmetics, balances, token selection, Add Cash deeplink (from options), tx stages, hash display, pending-submit queue, polling, failure/review states.

### M5-8 [OPS] Treasury
Safe multisig on Sepolia and mainnet; address in config; finance runbook for refunds and sweeps.

Done: Backend acceptance items 7, 8, 10; MINI-008, 009 with all three tokens on Sepolia.

---

## M6 — Subscriptions (1.5 weeks)

### M6-1 [BE] Pass purchase
`/subscriptions/checkout` → order kind=subscription → `applyPaidPeriod` (new, stack ≤ 3, upgrade conversion, downgrade queue); `subscription_periods`; events.

### M6-2 [BE] Lifecycle jobs
Hourly transitions active→grace→expired, reminder flags at T-3 days, unequip subscription cosmetics, cache invalidation.

### M6-3 [BE] Gate every feature
Practice limit, room creation limit, stats level, formats, history window, cosmetic collections, room customization. Test matrix: 3 tiers × each feature × boundary.

### M6-4 [MP] Plans UI
Comparison from API, current pass, queued periods, upgrade preview, reminder banner, stop reminders, refund request.

### M6-5 [PO] Prices (D-04 BLOCKING)
Set plan_version prices and gem pack prices in seed/admin.

Done: Backend acceptance item 9; MINI-010.

---

## M7 — Contracts, attestations, indexer (2 weeks; can overlap M5–M6)

### M7-1 [SC] `AchievementRegistry`
Per spec 04 §4.2; Solidity unit + fuzz tests; viem integration tests; claimId vector file; Slither clean; Ignition module wiring roles to Safes; deploy + verify on Sepolia; runbook.

### M7-2 [BE] Indexer process
Streams: `WalletProof.Proved`, `AchievementRegistry.*`, treasury `Transfer`s; cursors; reorg rewind; idempotent upsert; lag metric.

### M7-3 [BE] Relayer
KMS-backed viem account (local: env key), nonce management, `attestBatch`, budget cap, tx monitor, alerts.

### M7-4 [BE] Achievements engine
Rules on domain events, awards, cosmetic unlocks, consent check, eligibility, attestation queueing (flag `attestations.enabled` default false).

### M7-5 [MP] Achievements UI + consent toggle
List, earned badges, "Publish on Celo" opt-in explanation (public, permanent), attestation status with explorer link.

### M7-6 [PO] Security review booking
Independent review of both contracts before mainnet.

Done: SC-001…011 on Sepolia (incl. sample tx links for `WalletProof.prove`).

---

## M8 — WebApp (2–3 weeks)

M8-1 [WEB] skeleton + shared UI reuse · M8-2 [WEB] provider integration behind adapter (lazy-loaded) · M8-3 [BE] web auth strategy (token verification, server-side wallet lookup) · M8-4 [WEB] onboarding/dashboard/games/multiplayer (reuse) · M8-5 [BE+WEB+MP] wallet linking end-to-end (start on web, claim in MiniPay, conflict path) · M8-6 [WEB] shop/plans with `web.payments.enabled=false` · M8-7 [WEB] cookie consent, legal · M8-8 [WEB] Playwright E2E suite · M8-9 (after D-03) [BE+WEB] PSP integration with verified webhooks.

Done: WEB-001…012; cross-channel linking works.

---

## M9 — Admin (1.5–2 weeks)
M9-1 [BE] admin identity (password + TOTP), roles, audit middleware · M9-2 [BE] admin endpoints (Backend PRD §5.9) · M9-3 [ADM] app per PRD 06 · M9-4 [BE] two-person approval for adjustments/refunds.

---

## M10 — Production readiness (1.5 weeks)
| ID | Task |
|---|---|
| M10-1 | Load test: 1 000 concurrent sockets, 200 matches, 50 guesses/s; p95 targets met |
| M10-2 | Security: dependency audit, OWASP ASVS L2 checklist on API, pen-test of auth/payments/socket, contract review fixes |
| M10-3 | Observability dashboards + alerts (Backend PRD §14) + on-call rota for 24 h MiniPay SLA |
| M10-4 | Backup/restore drill; runbooks: payments stuck, relayer key compromise, pause contracts, ledger discrepancy, answer leak (rotate daily schedule) |
| M10-5 | Mainnet: deploy + verify contracts, Safes, treasury, config, token decimals assertion on 42220 |
| M10-6 | PageSpeed ≥ 90 on production Mini App URL; network manifest |
| M10-7 | Legal sign-off: Terms, Privacy, refund policy, age (D-16), operator entity (D-17), consumer-law withdrawal wording for digital content |
| M10-8 | MiniPay submission (PRD 02 §13) |
| M10-9 | Mainnet smoke test with real small payments in all three tokens + refund rehearsal |

---

## Cross-cutting definition of done (every task)
1. Types strict, lint clean, unit + integration tests added and green in CI.
2. Request/response schemas in `shared/schemas`; OpenAPI updated.
3. No secrets, answers or tokens in logs; new config validated at boot and documented in `.env.example`.
4. Migrations are forward-only and tested on a copy of staging data before production.
5. User-facing strings in i18n files; accessibility checked (keyboard, contrast, labels).
6. If behaviour depends on a decision default, it is configurable and logged in `DECISIONS_LOG.md`.

## Suggested timeline (single agent + PO, sequential with overlaps)
M0–M1: weeks 1–2 · M2: 3–4 · M3: 5–7 · M4: 8–9 · M5: 10–12 · M6: 13–14 · M7: 11–14 (overlap) · M8: 15–17 · M9: 18–19 · M10: 20–21. MiniPay-only launch is possible after M7 + M10 with WebApp and Admin following.
