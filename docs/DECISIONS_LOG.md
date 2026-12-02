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
