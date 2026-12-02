# Wordplay MiniPay App — Component PRD (v1.1)

Workspace: `miniPayApp/` · Depends on: `shared/schemas`, `shared/api-client`, `shared/contracts`, `shared/ui` · Parent: `00_Wordplay_General_PRD.md`

Primary launch experience. A mobile web app loaded inside MiniPay (Android and iOS; Opera Mini on Android). Backend owns all state; this app renders it.

---

## 1. Platform rules (from MiniPay docs — re-check at build time)
1. Served over HTTPS; works at 360×640 and up.
2. **Auto-connect on page load; never show a "Connect wallet" button.**
3. **Never ask the user to sign a message to access or authenticate.**
4. Detect with `window.ethereum` present; `window.ethereum.isMiniPay === true` only to branch UX (never for security).
5. Chains: Celo mainnet 42220, Celo Sepolia 11142220 only.
6. Users hold only USDm, USDC, USD₮ and no CELO. Never show "buy CELO for gas". Call it **"network fee"**, never "gas".
7. Fee abstraction: pass `feeCurrency` (USDC/USD₮ → adapter address; USDm → token address); MiniPay may override it.
8. Decimals per token from config (mainnet USDC/USD₮ = 6, USDm = 18; testnet differs).
9. Insufficient balance → MiniPay Add Cash deeplink **from config**, never hardcoded.
10. Show loading per transaction stage and the transaction hash.
11. Errors: branch on codes (`-32604`, `UserRejectedRequestError`), not message text.
12. Touch targets ≥ 44×44 px. In-app links to Terms, Privacy, Support. Operator entity clearly shown (not MiniPay).
13. Dependencies: exact versions, lockfile, frozen install, `ignore-scripts=true`, 7-day minimum release age.
14. Provide a full network manifest of every origin the app calls (API, socket, RPC, CDN, analytics).
15. Cannot be tested in Android emulator — physical device, MiniPay Developer Mode, "Use Testnet", HTTPS tunnel.

## 2. Stack
Next.js (App Router, TypeScript strict), React, Tailwind CSS, TanStack Query, Wagmi v3 + viem (injected connector only), `socket.io-client`, Zod (response validation via `@wordplay/schemas`), i18n via `next-intl` (English MVP). No ethers.js. No WalletConnect/RainbowKit/other connectors.

## 3. Wallet & auth module (`src/wallet/`)
`MiniPayWalletAdapter` implements `WalletAdapter` from `shared/schemas`:
```ts
interface WalletAdapter {
  detect(): 'minipay' | 'injected-other' | 'none';
  connect(): Promise<{ address: `0x${string}`; chainId: number }>; // silent in MiniPay
  getBalances(tokens: TokenConfig[]): Promise<Record<string, bigint>>;
  sendErc20Transfer(p: { token: TokenConfig; to: Address; amountUnits: bigint }): Promise<Hash>;
  sendContractCall(p: { address: Address; abi: Abi; functionName: string; args: unknown[] }): Promise<Hash>;
  onAccountChanged(cb): Unsubscribe; onChainChanged(cb): Unsubscribe;
}
```
Rules: wallet code is loaded with dynamic import **after first paint** of the landing page (`requestIdleCallback`), then auto-connects. Account or chain change → drop session state, re-run auth.

### 3.1 Auth state machine
```
idle → detecting → (none) unsupported
                 → connecting → connected → authenticating
authenticating → authenticated
               → proof_required → proof_sending → proof_confirming → authenticated
               → error (retry)
connected + wrong chain → network_mismatch
```
- `authenticating`: `POST /v1/auth/minipay/session {address, chainId}` with credentials (cookies).
- `proof_required` screen: "Confirm it's you on this device. You'll pay a tiny network fee (about $0.001)." Button "Confirm" → get challenge → `WalletProof.prove(challenge)` → post `txHash` → poll status. Shown also for wallet linking.
- Never auto-trigger a transaction; proof always requires a tap.

## 4. Routes

| Route | Purpose | Gate |
|---|---|---|
| `/` | Landing: value prop, how to play, plan comparison (from API, cached), CTA "Play" | Public, static, no wallet code in initial bundle |
| `/unsupported` | Outside MiniPay: explain, link to MiniPay download and to the WebApp | Public |
| `/onboarding` | Terms/Privacy consent, nickname, optional bio/avatar/language/visibility | Authenticated, profile incomplete |
| `/home` | Dashboard: daily card, practice, rooms, gems, plan, recent results, reminders banner | Authenticated |
| `/play/daily` | Daily challenge | Authenticated |
| `/play/practice` | Practice (shows remaining free plays) | Authenticated + limit |
| `/rooms` | Create room / enter code / active room | Authenticated (create limited) |
| `/r/[code]` and `/join/[token]` | Invite entry → join → room lobby | Authenticated |
| `/match/[id]` | Live match | Participant |
| `/shop` | Gem packs + cosmetics tabs | Authenticated |
| `/checkout/[orderId]` | Payment flow + status | Owner of order |
| `/plans` | Plan comparison, current pass, renew/upgrade | Public view; buy authenticated |
| `/profile`, `/profile/[handle]` | Own profile & stats; public profile | Authenticated / visibility |
| `/settings` | Profile edit, linked wallets, link code claim, on-chain consent, export/delete, logout | Authenticated |
| `/link` | Claim a web link code (deeplink target) | Authenticated |
| `/legal/terms`, `/legal/privacy`, `/support` | Required pages | Public |

## 5. Game UI
- Board + on-screen keyboard fit 360×640 without scrolling; physical keyboard supported when present.
- States: `loading, playing, submitting, won, lost, expired, reconnecting, error`.
- Optimistic UI only for typing; feedback rendered only from server response.
- Invalid word: shake + message, attempt not consumed.
- Keyboard letter states derived from server feedback history.
- Colour-blind mode toggle (settings) + icons/patterns in tiles.
- Results sheet: guess grid as emoji share text (no answer before day ends), streak, rewards earned, next-reset countdown from server `nextResetAt`.
- Never store answer or match state in localStorage/sessionStorage/IndexedDB; production build has no public source maps.

## 6. Multiplayer UI
- Lobby: members, ready toggles, host "Start" when full, share sheet (Web Share API fallback copy) with invite link and code.
- Match: own board; opponent strip shows attempts used + solved/failed only; countdown from `deadlineAt` corrected by `serverTime` offset.
- Socket reconnect: exponential backoff; on reconnect emit `match:resync {lastSeq}` and replace local state with snapshot; ignore events with `seq ≤ lastSeq`.
- App backgrounding (`visibilitychange`): on return, resync.

## 7. Payments UI (`/checkout/[orderId]`)
1. `GET /v1/payments/options` → tokens; read balances (batched multicall); pre-select the token with sufficient balance (prefer USDm → USDC → USD₮ order from config).
2. Price shown in USD with token amount; network-fee note.
3. `POST /v1/purchases` (Idempotency-Key persisted in sessionStorage per checkout attempt) → order.
4. Insufficient balance → "Add cash" button opening configured deeplink.
5. Tap "Pay" → `sendErc20Transfer` with `feeCurrency`; states: `awaiting_wallet → broadcasting → submitted (show hash + explorer link) → confirming → fulfilled | review | failed`.
6. Immediately `POST /v1/purchases/:id/submit {txHash}`; if that call fails, retry from a persisted pending queue (localStorage holds only `{orderId, txHash}`).
7. Poll `GET /v1/purchases/:id` (2 s, backoff to 10 s, stop at 5 min with "We'll finish this in the background" + support link).
8. Rejection (`UserRejectedRequestError`) → "Payment cancelled", order remains reusable until expiry.
9. Balances/entitlements refresh via `GET /v1/me` after `fulfilled`.

## 8. Subscriptions UI
Plans from API (never hardcoded); show "30-day pass, does not auto-renew", period end, queued periods, upgrade preview (days converted, computed by backend in checkout response), in-app reminder banner from `/me` flags, "Stop reminders" (cancel), refund-request link.

## 9. Performance budget
- Landing: static HTML, JS ≤ 90 KB gzipped initial, LCP ≤ 2.5 s on simulated slow 4G, CLS < 0.1.
- PageSpeed Insights mobile ≥ 90 on production URL (required for listing submission).
- Fonts: one variable font, `font-display: swap`, subset.
- Images: preset avatars and cosmetics as optimized WebP/SVG sprites.

## 10. Errors & empty states
Unsupported environment, wallet unavailable, network mismatch (prompt to switch testnet toggle in MiniPay settings for staging), proof required, proof failed, backend unreachable (retry), maintenance (from API `MAINTENANCE`), rate limited, payment cancelled/failed/in review, chain unavailable (purchases only), session expired (silent re-auth).

## 11. Security & privacy
No private keys or seed phrases ever requested or stored; no personal data in calldata; chain ID and contract/token addresses validated against `/payments/options` + bundled `shared/contracts` manifest before any tx; CSP with explicit origins (matches network manifest); cookies only from backend; analytics first-party and pseudonymous.

## 12. Requirements

| ID | Requirement | Acceptance |
|---|---|---|
| MINI-001 | Environment detection | MiniPay → auto-connect; other browser → `/unsupported` with WebApp link; no crash without `window.ethereum` |
| MINI-002 | Landing first | Landing paints with no wallet module in initial bundle (bundle analyzer check) |
| MINI-003 | Auto-connect | No connect button anywhere; connection starts after first paint |
| MINI-004 | Backend auth | Session via §3.1; no message signing anywhere (lint rule bans `signMessage`, `signTypedData`) |
| MINI-005 | Profile | Onboarding completes; nickname validation errors shown inline |
| MINI-006 | Games | Daily + practice playable on 360×640, no scrolling |
| MINI-007 | Multiplayer | Create/join/play/rematch; recover after reload and backgrounding |
| MINI-008 | Gems & cosmetics | Balance from server; buy cosmetic; equip |
| MINI-009 | Payments | Pay with each of USDm/USDC/USD₮ on Sepolia; hash shown; fulfilled only after backend confirmation |
| MINI-010 | Subscriptions | Buy pass, renew (stack), upgrade; entitlements update |
| MINI-011 | Wallet proof | New device flow completes with one tx |
| MINI-012 | Listing readiness | Submission checklist (§13) complete |

## 13. MiniPay submission checklist (owner: product; evidence in `miniPayApp/SUBMISSION.md`)
App name, tagline, 512×512 icon, category (Games), publisher, support URL (in-app), Terms + Privacy (in-app), production HTTPS URL, PageSpeed score, network manifest of all URLs/origins, exact-version dependency proof, `.npmrc` with `ignore-scripts=true`, verified contracts on Celoscan + sample tx links for `WalletProof.prove`, tested in Developer Mode on mainnet and Sepolia, 24-hour critical-fix SLA owner named.
