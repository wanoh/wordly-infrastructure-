# Decisions log

Append-only. One entry per decision change or confirmation. IDs match `PRD/00 §19`.

| Date | ID | Decision | Default or confirmed | By | Notes / evidence |
|---|---|---|---|---|---|
| 2026-12-02 | D-01 | MiniPay auth: device credential + WalletProof tx | Default (BLOCKING M3) | PRD v1.1 | Awaiting MiniPay team answer (M0-1) |
| 2026-12-02 | D-02 | MiniPay payments: ERC-20 transfer to treasury Safe + txHash verification | Default | PRD v1.1 | |
| 2026-12-02 | D-03 | Web payments: card PSP; web paid features off until chosen | Default (BLOCKING M8) | PRD v1.1 | |
| 2026-12-02 | D-04 | 30-day prepaid passes; prices TBD | Default (prices BLOCKING M6) | PRD v1.1 | |
| 2026-12-02 | D-05 | Privy smart wallets on Celo, own bundler/paymaster | Default (BLOCKING M8) | PRD v1.1 | Verify Celo support (M0-5) |
| 2026-12-02 | D-06…D-17 | See PRD/00 §19 | Defaults | PRD v1.1 | |
| 2026-12-02 | M1-1 | Node target = current LTS 26 (`.nvmrc`); `engines.node` floor `>=22.14.0` so existing dev machines can install | Agent default — PO to confirm | Claude (agent) | nodejs.org/dist/index.json checked 2026-12-02: v26 "Lithium" is LTS. CI/containers should use 26; raise the floor once dev machines upgrade |
| 2026-12-02 | M1-1 | TypeScript pinned to 6.0.3, not 7.x | Agent default | Claude (agent) | TS 7 (native port) drops the JS compiler API; typescript-eslint 8.74 peer range is `<6.1.0`. Revisit when typescript-eslint supports 7 |
| 2026-12-02 | M1-1 | Shared tooling versions pinned once via pnpm `catalog:` in `pnpm-workspace.yaml` | Agent default | Claude (agent) | Exact versions, all ≥ 7 days old at pin time |
| 2026-12-02 | M1-4 | Shared packages are built with `tsup` to ESM + `.d.ts` (Shared PRD §2 "pick one in M1"); turbo runs `^build` before typecheck/lint/test | Agent default | Claude (agent) | |
| 2026-12-02 | M1-4 | `tsup` pinned to 8.5.1, not 9.0.0 | Agent default (temporary) | Claude (agent) | tsup 9 needs Node ≥ 22.18; dev machine runs 22.14. Move to 9.x once Node is upgraded to 26 |
| 2026-12-02 | M1-5 | `normalize` trims surrounding whitespace and checks A–Z **before** uppercasing | Agent default | Claude (agent) | Prevents `ß`→`SS`, `ﬁ`→`FI`, `ı`→`I` turning into different valid guesses. Invalid characters → `VALIDATION_FAILED`; wrong length → `INVALID_GUESS_LENGTH` |
| 2026-12-02 | D-06 | H2H full ties (same solved, attempts and server solve ms) share a rank (1, 1, 3); unsolved players are also ordered by attempts ↑ per the literal ranking key | Agent default — **PO to confirm** | Claude (agent) | PRD §7.3 gives the key but not tie handling. Implemented in `rankPlayers`; easy to change |
| 2026-12-02 | M1-6 | `testcontainers` pinned to 11.14.0 (not 12.x) | Agent default (temporary) | Claude (agent) | 12.x requires Node ≥ 22.22 / undici 8 (≥ 22.19); dev machine runs 22.14. Upgrade with Node |
| 2026-12-02 | M1-6 | Added error code `INTERNAL_ERROR` (HTTP 500) to `ErrorCode` | Agent default | Claude (agent) | Backend PRD §5 list had no code for unexpected failures; message is generic, details never leaked |
| 2026-12-02 | M1-6 | HTTP status per error code (`backend/src/http/errors.ts`), e.g. `LIMIT_REACHED`/`ENTITLEMENT_REQUIRED` 403, `NOT_IN_WORD_LIST` 422, `ORDER_EXPIRED` 410, `CHAIN_UNAVAILABLE`/`MAINTENANCE` 503 | Agent default | Claude (agent) | PRD fixes only `PROOF_REQUIRED` = 409. Clients branch on `code`, not status |
| 2026-12-02 | M1-6 | Health probes mounted at `/health/live` and `/health/ready` (no `/v1` prefix); OpenAPI at `/v1/openapi.json` outside production, committed copy in `backend/openapi.json` with a drift test | Agent default | Claude (agent) | Matches Implementation Plan M1-3 wording; infra probes stay version-independent |
| 2026-12-02 | M1-6 | New profiles default to `visibility = 'private'` until the player chooses during onboarding | Agent default — **PO to confirm** | Claude (agent) | PRD lists the field but not its default; chose the privacy-by-design option (P3) |
| 2026-12-02 | M1-6 | Backend dev runs TypeScript via Node's built-in type stripping (`--experimental-strip-types`); production builds with `tsc` | Agent default | Claude (agent) | Avoids an extra dependency (tsx). `erasableSyntaxOnly` enforces compatible syntax |
| 2026-12-02 | M1-6 | `sessions.player_id` is NOT NULL; admin sessions (channel `admin`) to be revisited with `admin_users` in M9 | Agent default | Claude (agent) | |
| 2026-12-03 | M1-7 | Solidity pinned to 0.8.39, `evmVersion: cancun`, optimizer 200 runs; `default` and `production` profiles identical | Agent default | Claude (agent) | docs.celo.org checked 2026-12-03: Celo is an OP Stack L2 with Ethereum opcodes but names no fork. Cancun (one behind latest) is conservative; confirm on Sepolia in M3-0 |
| 2026-12-03 | M1-7 | Hardhat `chainType: "generic"` for Celo networks and the simulated network | Agent default | Claude (agent) | hardhat.org/docs checked 2026-12-03: `generic` is the default; `op` models OP-specific gas/precompiles but not Celo's CIP-64 fee-currency txs |
| 2026-12-03 | M1-7 | Verification: Etherscan v2 (`api.etherscan.io/v2/api`, one key) for Celoscan + Blockscout (`celo.blockscout.com/api`, `celo-sepolia.blockscout.com/api`) via explicit `chainDescriptors` | Agent default | Claude (agent) | Hardhat 3.22 has no built-in Celo descriptors. Blockscout API path is the standard `/api` (Celo docs do not list it) — confirm at first verify in M3-0 |
| 2026-12-03 | M1-7 | Export writes `shared/contracts/manifest.json` + `src/generated/{abis,manifest}.ts` (ABIs `as const`, no timestamps → drift-checkable); deployment files accepted only for 42220 / 11142220 | Agent default | Claude (agent) | |
| 2026-12-03 | M1-7 | Slither config committed (`fail_on: medium`) but not run locally; runs in CI (M1-8) | Agent default | Claude (agent) | |
| 2026-12-03 | M1-8 | CI = GitHub Actions, 5 parallel jobs (check, integration, slither, audit, secrets), 15-min cap each; actions pinned by commit SHA, gitleaks image by digest; Node from `.nvmrc` (26) | Agent default | Claude (agent) | |
| 2026-12-03 | M1-8 | Slither compiles sources with solc directly (`--compile-force-framework solc`), not via Hardhat artifacts | Agent default | Claude (agent) | Hardhat 3 artifact format (`hh3-artifact-1`) support in crytic-compile unverified; verified locally: clean contract → 0 results, `arbitrary-send-eth` → exit ≠ 0 |
| 2026-12-03 | M1-8 | Audit gate `pnpm audit --audit-level high`; `ws` override + two time-boxed exceptions (cross-spawn until 2026-12-06, keystore zod 3) | Agent default | Claude (agent) | docs/DEPENDENCY_EXCEPTIONS.md |
