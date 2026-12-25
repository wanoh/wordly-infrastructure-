# Wordplay

MiniPay-first multiplayer word game on Celo. PRD package v1.1 (2 December 2026).

## Documents
- `CLAUDE.md` — rules and working loop for coding agents (start here)
- `docs/PRD/00_Wordplay_General_PRD.md` — authoritative baseline, change list, decision register
- `docs/PRD/01_Wordplay_WebApp_PRD.md`
- `docs/PRD/02_Wordplay_MiniPay_App_PRD.md`
- `docs/PRD/03_Wordplay_Backend_PRD.md`
- `docs/PRD/04_Wordplay_Smart_Contracts_PRD.md`
- `docs/PRD/05_Wordplay_Shared_Packages_PRD.md`
- `docs/PRD/06_Wordplay_AdminApp_PRD.md`
- `docs/IMPLEMENTATION_PLAN.md` — milestones M0–M10, task-level
- `docs/LOOPHOLES_AND_RISKS.md` — gaps found in v1.0 and how v1.1 closes them
- `docs/DECISIONS_LOG.md` — append-only decision record
- `docs/runbooks/treasury.md` — treasury Safe setup, refunds, sweeps, rotation (finance + ops)

## Layout
```
wordplay/
  backend/          Express API, Socket.IO, workers, indexer
  miniPayApp/       MiniPay Mini App (primary)
  webApp/           Browser app (secondary, M8)
  adminApp/         Operations console (M9)
  smartContracts/   WalletProof, AchievementRegistry (Hardhat 3)
  shared/           schemas, api-client, game-engine, contracts, ui, config
  docs/
```
Each app stays independently buildable and deployable; `shared/*` are private workspace packages.
