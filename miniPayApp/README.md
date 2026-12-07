# miniPayApp

The Wordplay Mini App for MiniPay (MiniPay PRD `docs/PRD/02`). Next.js App Router, built as a
**static export**: `pnpm build` writes plain files to `out/` for any static host or CDN.

## Develop

```sh
cp .env.example .env.local        # public build config, never secrets
pnpm --filter miniPayApp dev      # http://localhost:3000 (backend: pnpm dev at the root)
```

`pnpm dev` at the repo root starts Postgres/Redis, the backend and this app.

## Build and preview like production

```sh
pnpm --filter miniPayApp build         # next build + scripts/postbuild.ts
pnpm --filter miniPayApp check:bundle  # CI gate: landing JS budget, no wallet code, CSP on every page
pnpm --filter miniPayApp start         # serves out/ with _headers and _redirects applied
```

`postbuild` adds to `out/`:

- **CSP:** a `<meta>` policy at the top of each page that allows that page's inline scripts by hash.
- **`_headers`:** security headers, `frame-ancestors`, and immutable caching for `/_next/static`.
- **`_redirects`:** dynamic routes (`/r/ABC` → the prebuilt `/r/_` page).
- **`network-manifest.json`:** every origin the app contacts.

To see what is in a bundle, run `pnpm --filter miniPayApp exec next analyze`.

## Component showcases (not in production)

`/dev/ui` shows every `@wordplay/ui` component, including a colour-blind palette switch. `/dev/game` shows the board and keyboard at full screen. Both use sample data only.

They are `page.dev.tsx` files. `next.config.ts` treats that extension as a page only when `NEXT_PUBLIC_DEPLOY_ENV` is not `production`, so production builds don't contain them at all.

## Wallet and sign-in

`src/auth/boot.tsx` loads the wallet runtime (`src/wallet/runtime.ts`, Wagmi + viem) after first paint. It auto-connects to `window.ethereum`, checks the chain, and calls `POST /v1/auth/minipay/session`. Pages under `RequireAuth` show the connecting, wrong-network, device-proof or error screens until the player is signed in. The state machine is `src/auth/flow.ts` (unit tests in `test/auth-flow.test.ts`).

To try it in a desktop browser with an injected wallet (e.g. a test MetaMask on Celo Sepolia), set `NEXT_PUBLIC_ALLOW_INJECTED_WALLETS=true` in `.env.local`. This is refused in production builds. The device proof needs `WalletProof` deployed on the configured chain; until then the proof screen reports it as unavailable.

## Test inside MiniPay

The app can't run in an Android emulator. You need a physical device:

1. Build, then run `start` (or `dev`), and expose it over HTTPS with a tunnel (e.g. `ngrok http 3000`).
2. In MiniPay, open Settings → About and tap the version number repeatedly. Then go to Developer Settings and enable Developer Mode. Turn on "Use Testnet" (Celo Sepolia).
3. Use "Load test page" and enter the HTTPS URL.
4. Add the tunnel origin to the backend's `ALLOWED_ORIGINS`, and set `NEXT_PUBLIC_API_ORIGIN` to an HTTPS API.

(docs.minipay.xyz, checked 2026-12-07.)

## Rules that apply here

- **Wallet:** no "Connect wallet" button and no message signing. Lint bans `signMessage`/`signTypedData`, ethers and other connectors. Wallet code loads only after first paint, and the landing gate fails if it reaches the landing bundle.
- **Server authority:** the client never computes outcomes. Answers and match state are never stored on the device, and there are no public source maps.
- **Config:** everything environment-specific comes from `NEXT_PUBLIC_*` (validated at build).
- **Dynamic routes:** pages read their parameter from the URL after hydration (`src/lib/path-segment.ts`), not from `params`.
