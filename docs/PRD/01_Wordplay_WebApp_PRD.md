# Wordplay WebApp — Component PRD (v1.1)

Workspace: `webApp/` · Depends on: `shared/schemas`, `shared/api-client`, `shared/contracts`, `shared/ui` · Parent: `00_Wordplay_General_PRD.md`

Secondary channel for desktop and mobile browsers. Same backend, rules, economy, entitlements and Player model as MiniPay. Never the source of truth for outcomes, wallet ownership, balances or purchases. Build in M8 (after MiniPay MVP); shares UI components with `miniPayApp` through `shared/ui`.

---

## 1. Stack
Next.js (App Router, TypeScript strict), React, Tailwind, TanStack Query, `socket.io-client`, Zod, `next-intl`. Identity + embedded wallet: **Privy** React SDK with smart wallets on Celo (D-05 default) behind `WebIdentityAdapter` + `WalletAdapter`. viem for any chain call. No ethers.js.

**BLOCKING (M8 start):** confirm the chosen provider supports smart accounts on Celo 42220 and 11142220 and configure our own bundler + paymaster URLs (provider defaults are rate-limited). If not supported, use the provider's embedded EOA as the wallet (still `provider_verified`) and record the change.

## 2. Identity flow
1. Visitor browses public pages; identity SDK is not loaded on `/`, `/games`, `/subscriptions`, legal pages until the user taps Sign in / Play (dynamic import).
2. Sign in → provider modal (Google, Apple, email OTP — configurable).
3. Provider creates/retrieves embedded signer + smart account.
4. Client calls `POST /v1/auth/web/session` with the provider access token in `Authorization: Bearer`. Backend verifies the token and fetches the smart-account address server-side. Client never sends an address for identity.
5. Backend sets `wp_session` + `wp_csrf` cookies (domain shared with API subdomain).
6. First run → onboarding (consents, nickname, optional bio/avatar/language/visibility) → dashboard.
7. Logout clears backend session and provider session.

Wallet states shown: `not_started, connecting, ready, failed, unsupported`. Failures offer retry + support link and never corrupt the backend session.

## 3. Routes

| Route | Purpose | Access |
|---|---|---|
| `/` | Landing | Public |
| `/games` | Catalogue preview | Public; play requires auth |
| `/play/daily`, `/play/practice` | Games | Auth (+ limit) |
| `/multiplayer` | Create room / enter code | Auth |
| `/r/[code]`, `/join/[token]` | Invite entry | Auth (redirect back after sign-in) |
| `/match/[id]` | Live match | Participant |
| `/shop` | Gem packs + cosmetics | Auth; purchase buttons follow D-03 flag |
| `/checkout/[orderId]` | Payment | Owner |
| `/subscriptions` | Plans + management | Public view; buy auth |
| `/profile`, `/u/[handle]` | Own / public profile | Auth / visibility |
| `/settings` | Profile, linked wallets, **Link MiniPay wallet** (shows code + QR + deeplink), consents, sessions, export/delete | Auth |
| `/legal/terms`, `/legal/privacy`, `/legal/cookies`, `/support` | Required | Public |

## 4. Functional requirements

| ID | Requirement | Acceptance |
|---|---|---|
| WEB-001 | Public landing | Loads with no identity/wallet SDK in initial bundle |
| WEB-002 | Social login | Token verified server-side; cancelled/failed login recoverable |
| WEB-003 | Embedded smart account | Address obtained by backend from provider API and linked as `provider_verified` |
| WEB-004 | Profile | Same validation as MiniPay (shared schemas) |
| WEB-005 | Dashboard | Catalogue, plan state, gems, recent activity from `/v1/me` |
| WEB-006 | Game UI | Shared components; full physical-keyboard play (Enter, Backspace, letters) |
| WEB-007 | Multiplayer | Same socket contract and resync as MiniPay |
| WEB-008 | Shop | Prices from API; gem-pack/plan purchase hidden behind `web.payments.enabled` flag until D-03 |
| WEB-009 | Subscriptions | Plan comparison, current pass, period end, renew/upgrade (when payments enabled) |
| WEB-010 | Account settings | Linked identities and wallets, active sessions (revoke), consents, export, delete |
| WEB-011 | Link MiniPay wallet | Start link → code/QR/deeplink → status poll → success or `WALLET_CONFLICT` explanation |
| WEB-012 | Cookie consent | EU consent banner for non-essential analytics; essential cookies documented |

## 5. Payments (D-03)
- Default rail: card checkout via PSP / merchant of record (redirect or embedded), order created by backend, fulfilment only on verified webhook.
- Optional rail: stablecoin transfer from the smart account (gas sponsored by paymaster, scoped to our token-transfer calls only) using the same order/verification flow as MiniPay; requires funded smart account.
- Until D-03 is approved, web shows plans and cosmetics; gem-pack and pass purchase buttons read "Available in the MiniPay app" (flag-controlled).

## 6. UI & state rules
Mobile-first responsive; WCAG 2.2 AA; colour-blind mode; never store answers or authoritative match state client-side; entitlements rendered from `/v1/me`, never hardcoded; gem balance refreshed after confirmed operations; production source maps not publicly served.

## 7. Security
httpOnly session cookie, CSRF double-submit header on state changes, strict CSP, Origin allowlist on backend, OAuth handled by provider SDK (state/PKCE), no provider secrets client-side (only public app ID), paymaster restricted by allowed domains and sponsorship policy (only allowlisted contracts/methods), rate limits server-side.

## 8. Acceptance
Works on current Chrome, Safari, Firefox, Edge (desktop + mobile); auth/wallet/link/game/subscription-gate flows covered by Playwright E2E against a staging backend with provider test accounts; no paid feature reachable without backend entitlement.
