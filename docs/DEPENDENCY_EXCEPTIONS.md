# Dependency exceptions

Every override, accepted audit finding, or install-script exception lives here with a reason,
an owner and a review date (CLAUDE.md rule 9). CI (`pnpm audit --audit-level high`) fails on
any high/critical finding not listed in `pnpm-workspace.yaml → auditConfig.ignoreGhsas`.

## Overrides (`pnpm-workspace.yaml → overrides`)

| Package | Override | Reason | Remove when |
|---|---|---|---|
| `ws` | `>=8.0.0 <8.23.0` → `8.23.0` | GHSA-37g9-w4hg-h9qr (high, memory-exhaustion DoS). `viem@2.58.6` pins `ws@8.21.0` | viem depends on `ws ≥ 8.23.0` |

## Accepted audit findings (`auditConfig.ignoreGhsas`)

| Advisory | Package / path | Severity | Why accepted | Review by |
|---|---|---|---|---|
| GHSA-ghv9-86vm-4v8m | `cross-spawn@7.0.x` via `eslint` (dev only) | critical | Windows-only command injection when spawning batch files. Dev tooling on macOS/Linux CI only. Patched `7.1.x` was released 2026-11-28/29, inside the 7-day minimum release age | **2026-12-06**: add override `cross-spawn@<7.1.0 → 7.1.2`, remove this entry |
| GHSA-mrhx-c7xc-m3w5 | `zod@3.25.76` via `@nomicfoundation/hardhat-keystore` (dev only) | high | Memory exhaustion on oversized arrays. Keystore is a local CLI with no untrusted input. Fix exists only in zod 4 (breaking for the keystore). App code uses `zod@4.6.7` (patched) | When hardhat-keystore moves to zod 4; re-check monthly |

## Install scripts

None. `ignore-scripts=true` is never bypassed.
