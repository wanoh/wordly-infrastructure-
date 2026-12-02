# CLAUDE.md — Wordplay monorepo instructions for coding agents

## Read order
1. `docs/PRD/00_Wordplay_General_PRD.md` (authoritative; §0 lists changes, §19 decisions)
2. `docs/LOOPHOLES_AND_RISKS.md`
3. `docs/IMPLEMENTATION_PLAN.md` — work strictly in milestone/task order
4. The component PRD for the workspace you are touching (`01` web, `02` MiniPay, `03` backend, `04` contracts, `05` shared, `06` admin)

## Layout
```
backend/  miniPayApp/  webApp/  adminApp/  smartContracts/
shared/{schemas,api-client,game-engine,contracts,ui,config}
docs/{PRD,spikes}/  docs/DECISIONS_LOG.md
```
pnpm workspaces + Turborepo. Node current LTS. TypeScript strict everywhere.

## Non-negotiable rules
1. **Server authority.** Clients never compute outcomes, rewards, balances or entitlements. Answers never leave the backend before a session/match ends.
2. **No message signing in miniPayApp.** Never call `signMessage` / `signTypedData`; never render a "Connect wallet" button. Auto-connect only.
3. **viem only.** No ethers.js anywhere.
4. **Never trust a client-supplied address for identity.** Follow `MiniPayAuthStrategy` / web strategy exactly (Backend PRD §6).
5. **Only `ledger.service` changes gem balances**; every posting has an idempotency key; amounts are `bigint`.
6. **Token amounts:** `bigint` in code, decimal strings on the wire; decimals come from config and are asserted on-chain at boot. Never assume 18.
7. **Config over code:** prices, limits, timers, token lists, addresses, deeplinks, chain IDs come from config/DB. Nothing commercial is hardcoded in clients.
8. **Schemas first:** add/modify Zod schemas in `shared/schemas` before implementing an endpoint or socket event; validate input and output.
9. **Dependencies:** exact versions only (`save-exact`), never bypass `ignore-scripts`, respect 7-day minimum release age, commit the lockfile. Ask before adding a new dependency that isn't named in a PRD.
10. **Networks:** Celo mainnet 42220, Celo Sepolia 11142220. Alfajores is retired.
11. **Privacy:** nothing personal on-chain or in logs. Never log tokens, credentials, answers or full IPs.
12. **Decisions:** if a PRD marks something BLOCKING or open, implement the documented default behind config/adapter and append to `docs/DECISIONS_LOG.md`. Do not invent product rules; ask.
13. **External platform facts change.** Before implementing MiniPay, Privy (or chosen provider), Celo fee-currency or Hardhat specifics, check the current official docs (docs.minipay.xyz, docs.celo.org, provider docs) and note the date checked in the PR.

## Working loop per task
1. Restate the task ID and its "done when".
2. Write/extend tests first for domain logic (engine, ledger, payments, entitlements, auth).
3. Implement; run `pnpm check` and the workspace's integration tests.
4. Update `.env.example`, OpenAPI and docs touched.
5. Small commits with the task ID in the message (e.g. `M2-5: guess idempotency`).

## Commands (create in M1)
`pnpm dev` · `pnpm check` · `pnpm test:integration` · `pnpm --filter backend db:migrate` · `pnpm --filter backend seed:all` · `pnpm --filter smartContracts test` · `pnpm --filter smartContracts export`
