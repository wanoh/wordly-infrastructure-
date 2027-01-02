# miniPayApp device QA (M3-8)

Checks that need a real phone running MiniPay: auto-connect, cookies surviving restarts, the
device proof, network switching, offline, and the screens on a small display. Run it on one
Android and one iOS phone and record the results below.

**Done when** (Implementation Plan M3-8): MINI-001…006 and MINI-011 pass on device, and D-01
is answered by the MiniPay team.

MiniPay docs checked 2026-12-08: <https://docs.minipay.xyz/getting-started/test-in-minipay.html>,
<https://docs.minipay.xyz/getting-started/submit-your-miniapp.html>.

> **Public repo.** Never paste a wallet address, transaction hash, tunnel URL, cookie or
> token into this file. The `/dev/qa` report leaves them out on purpose.

---

## 1. Why one origin

Session cookies are `SameSite=Lax` (Backend PRD §6), so the app and the API must be on the
same site. Render's `*.onrender.com` is its own site, so a phone build that points at the
Render staging API cannot sign in. For QA the preview server serves the app **and**
forwards `/v1/*` and `/health/*` to a local backend. One HTTPS tunnel then serves both from
the same origin. Production must keep the app and the API on one site as well (for example
`app.example.com` and `api.example.com` with `COOKIE_DOMAIN=example.com`), which is part of
D-14.

```
phone (MiniPay) ──https──▶ ngrok ──▶ preview :3000 ──┬─ static app (out/)
                                                      └─ /v1, /health ─▶ backend :4000
```

## 2. One-time setup

1. **ngrok.** The MiniPay docs recommend it, and it is already installed on the QA machine.
   Sign in and claim the free static domain in the ngrok dashboard (Domains), for example
   `your-name.ngrok-free.app`. A fixed domain means the app is built once.
2. **Phone.** Install MiniPay (Android: Play Store; iOS: App Store) and create an account.
   Then: Settings → About → tap the version number until Developer Mode is confirmed →
   back to Settings → **Developer Settings** → enable **Developer Mode** and turn on
   **Use Testnet** (Celo Sepolia, 11142220).
3. **Testnet funds.** For MINI-011 the wallet needs a little Sepolia stablecoin to pay the
   network fee. Use the Celo Sepolia faucet linked from docs.celo.org.
4. **WalletProof on Sepolia** (needed for MINI-011). Deployed 2026-12-24 at
   `0x2307a82B193de1bACD47fd304b7063B3A0F9032D`, verified on
   [Blockscout](https://celo-sepolia.blockscout.com/address/0x2307a82B193de1bACD47fd304b7063B3A0F9032D#code)
   and Sourcify (record: `smartContracts/deployments/11142220.json`). Put these in
   `backend/.env` (Render staging has them in `render.yaml`):
   ```sh
   WALLET_PROOF_ADDRESS=0x2307a82B193de1bACD47fd304b7063B3A0F9032D
   CHAIN_RPC_URL=https://forno.celo-sepolia.celo-testnet.org
   ```
   To redeploy (a new address means updating both places):
   ```sh
   cd smartContracts
   export CELO_SEPOLIA_DEPLOYER_PRIVATE_KEY=…   # or: pnpm exec hardhat keystore set …
   pnpm exec hardhat ignition deploy ignition/modules/WalletProof.ts --network celoSepolia
   pnpm exec hardhat verify blockscout --network celoSepolia --build-profile production <address>
   node --experimental-strip-types scripts/record-deployment.ts --chain 11142220 --contract WalletProof
   pnpm export
   ```

## 3. Each QA session

Replace `QA_HOST` with your ngrok domain (host only, no `https://`). Use three terminals.

```sh
# Database and Redis (docker compose), plus reference data, once per machine
pnpm --filter backend db:migrate && pnpm --filter backend seed:all

# 1. Backend: accept the tunnel origin, set cookies for its host, trust ngrok + preview
cd backend
PUBLIC_API_ORIGIN=https://QA_HOST ALLOWED_ORIGINS=https://QA_HOST \
COOKIE_DOMAIN=QA_HOST TRUST_PROXY=2 pnpm dev

# 2. App: built for the tunnel origin, API on the same origin, served with the API proxy
cd miniPayApp
NEXT_PUBLIC_API_ORIGIN=https://QA_HOST pnpm build
API_PROXY=http://localhost:4000 pnpm start

# 3. Tunnel
ngrok http --url=https://QA_HOST 3000
```

Check from the laptop: `https://QA_HOST/health/live` returns `{"status":"ok",…}`.

On the phone: MiniPay → Developer Settings → **Load test page** → `https://QA_HOST` → Load.

- **ngrok warning page.** The free plan shows an ngrok warning page on the first visit.
  Tap **Visit Site** once; ngrok remembers the choice with a cookie.
- **`/dev/qa`** (`https://QA_HOST/dev/qa`, not in production builds) shows what the app sees:
  auth state, chain, whether the server accepts the session, whether the CSRF cookie
  exists, and an event log (page loads, background/foreground, online/offline, auth
  changes). The log is stored on the phone, so it survives a reload or a kill and reopen.
  **Copy report** copies a text summary (no address or handle) to paste into section 5.

## 4. Checklist

Mark each cell ✅ pass, ❌ fail (add a note in section 5) or ⏭️ skipped (with reason).

| # | Check | Steps | Expected | Android | iOS |
|---|---|---|---|---|---|
| 1 | **MINI-001** outside MiniPay | Open `https://QA_HOST` in the phone's normal browser (Chrome / Safari) | Landing shows; **Play** leads to `/unsupported` with MiniPay and WebApp links; no crash | | |
| 2 | **MINI-001/003** first run in MiniPay | Load test page → `https://QA_HOST` | Landing paints first, then signs in on its own. **No Connect button anywhere.** `/dev/qa`: `authenticated`, `new` | | |
| 3 | **MINI-002** landing speed | Clear MiniPay app data or use a new phone; load the landing | Text visible at once; no blank screen while the wallet loads | | |
| 4 | **MINI-004** no signing | Go through the whole checklist | MiniPay **never** asks to sign a message. Only check 10 opens a transaction prompt | | |
| 5 | **MINI-005** onboarding | First run: agree to Terms and Privacy (open both links), pick a nickname, try a taken or rude one | Inline error for bad nicknames; finishing lands on Home | | |
| 6 | **MINI-006** daily | Home → Play today's puzzle; play to the end; share | Board **and** keyboard fit without scrolling; keys easy to hit; share sheet opens with an emoji grid and no letters | | |
| 7 | **MINI-006** practice | Home → Practice; play; Play again | "N left today" counts down; Home shows the result | | |
| 8 | Reload | Pull to refresh, or MiniPay's reload, on Home and mid-game | Still signed in (`returning`); game resumes with the same guesses | | |
| 9 | Background / restore | Mid-game: switch to another app for 1 min, return; then for 10+ min | Same screen, still signed in; `/dev/qa` log shows `visibility hidden` then `visible`; a guess typed before leaving can still be sent | | |
| 10 | **Kill + reopen (cookie persistence, L18)** | Close MiniPay fully (swipe away), reopen, Load test page again | **Signed in without a proof prompt.** `/dev/qa`: `authenticated`, `returning`, server session `minipay, expires …`. **If a proof is asked for here, record ❌ and stop: it means cookies are lost (L18, revisit D-01)** | | |
| 11 | **MINI-011** new device proof | Same wallet on a second phone, or MiniPay → clear app data / reinstall (same account) | "Confirm it's you" screen; tap Confirm → MiniPay transaction prompt with a small network fee → signed in after confirmation. Never starts without the tap | | |
| 12 | Proof cancelled | Repeat 11 and reject the transaction in MiniPay | Friendly "cancelled" message with Try again; nothing breaks | | |
| 13 | Network mismatch | Turn **Use Testnet** off, reopen the app | "Wrong network" screen explaining how to switch; no backend sign-in. Turn testnet back on → signs in again | | |
| 14 | Offline | Airplane mode on Home, then mid-guess; turn it off | Home: "Couldn't load this" + Try again. Mid-guess: "Reconnecting…", and the guess lands **once** when back online | | |
| 15 | Legal and support | Footer links: Terms, Privacy, Support | Pages open and read well; the operator line says "not MiniPay" | | |
| 16 | Colour-blind mode | Settings → colour-blind palette on; play a guess | Tiles use the other palette and keep their marks | | |
| 17 | Sign out | Settings → Sign out → Sign in again | Signed-out screen; signing in again needs no proof on the same phone | | |

### MINI-007 head-to-head (M4-5): two phones, A and B

Both phones on the same QA session (§3). The preview proxy forwards `/socket.io/` WebSocket
upgrades, so nothing else is needed.

| # | Check | Steps | Expected | A | B |
|---|---|---|---|---|---|
| 18 | Create and invite | A: Home → Play a friend → Create a room → Invite | Lobby shows A as host and the room code; share sheet opens with link and code; Copy works | | |
| 19 | Join by link | B: open the shared link (or Load test page → `https://QA_HOST/join/<token>`) | B lands in the same lobby; A sees B appear and come online without a reload | | |
| 20 | Join by code | Leave on B; B: Rooms → enter the code (try lower case and a typo first) | Typo: "check the code"; right code joins | | |
| 21 | Ready and start | Both tap Ready; A taps Start | Start enabled only when full and all ready; both phones go to the match with a 3 s countdown | | |
| 22 | Play | Both guess | Own board only; opponent strip shows **only** guesses used and solved/failed, never letters or colours; timer matches on both phones (±1 s) | | |
| 23 | Reload mid-match | B: MiniPay reload mid-match | Same match, same guesses, timer continues | | |
| 24 | Background mid-match | A: switch apps for ~20 s, return; then airplane mode for ~20 s with a guess typed and sent | Returns to the live state; B sees A "Away" then back; the guess lands **once** | | |
| 25 | Results and rematch | Finish the match; both tap Rematch | Results show ranking and the answer; both back in the lobby with ready on; A starts again → new word | | |
| 26 | Leave | B leaves during a match; then A closes the room in the lobby | B forfeits (A sees it); after Close both see "room ended" | | |

### Shop and checkout (M5-7): one phone, Celo Sepolia test stablecoins

Backend with `TREASURY_ADDRESS` set, worker running, and the QA wallet holding a little
USDm and USDC on Celo Sepolia (and one wallet with none, for Add Cash).

| # | Check | Steps | Expected | Result | Notes |
|---|---|---|---|---|---|
| 27 | Shop | Home → tap the gem count | Shop opens on Gems: packs with USD prices; balance matches Home | | |
| 28 | Token choice | Tap a pack | Sheet lists USDm, USDC, USD₮ with balances; the first one that covers the price is selected; ones that don't are disabled; "network fee" note (never "gas") | | |
| 29 | Pay | Tap Pay | Checkout opens and MiniPay asks to approve the transfer **once**; the fee is in the chosen stablecoin. After approving: "Payment sent" with the hash and explorer link → "Confirming" → "Done! N gems were added"; balance updated on Shop and Home | | |
| 30 | Cancel | Buy again, reject in MiniPay | "Payment cancelled"; Try again opens MiniPay again for the **same** order | | |
| 31 | Close mid-payment | Buy, approve, then swipe MiniPay away at once; reopen and go to the Shop | The order still completes (gems arrive within a minute); no second payment asked | | |
| 32 | Add Cash | Wallet without enough of any stablecoin: tap a pack | "Add cash" opens MiniPay's add-cash screen (if the deeplink is configured) | | |
| 33 | Cosmetics | Cosmetics tab: buy an item with gems, equip it, remove it | Gems drop by the price once (double-tap buys once); Equipped/Equip toggles; not enough gems → message and switch to Gems | | |

### Achievements and "Publish on Celo" (M7-5): one phone

Backend with the starter achievements seeded (`seed:all`). For rows 37–38 also: the
worker running with a relayer (runbook §7–8) and `attestations.enabled` on.

| # | Check | Steps | Expected | Result | Notes |
|---|---|---|---|---|---|
| 34 | List | Profile with a new player | "Achievements": "0 of 5 earned", every card "Not earned yet"; First win says it unlocks a profile badge; no "Connect wallet" anywhere | | |
| 35 | Earn | Win today's daily, open Profile | First win shows "Earned <date>" and the summary "1 of 5 earned"; the gem balance rose only by the daily reward (achievements pay no gems) | | |
| 36 | Opt in | Settings → Publish on Celo → tap the switch | The explanation opens first (public, permanent, pseudonym, wallet line); nothing is saved until "Publish on Celo"; "Not now" closes it with the switch off. MiniPay asks for **nothing** (no signature, no transaction) | | |
| 37 | Status | Opted in, flag on: open Profile after a minute | First win: "Waiting to be published on Celo" → "Publishing on Celo…" → "Published on Celo" with "View on the block explorer" opening the transaction on Celo Sepolia | | |
| 38 | Opt out | Switch off in Settings | Saved at once; status line "Off"; a published achievement keeps its link; one still waiting shows "Not published on Celo" | | |
| 39 | Not live | Flag off, opted in | Status line says publishing hasn't started and the choice is saved | | |

## 5. Results

Copy this block once per device.

```
Date (UTC):
Tester:
Phone / OS version:
MiniPay version:
Network: Celo Sepolia (Use Testnet on)
App commit:
Second phone (checks 18–26):
Failures and notes (check # → what happened):
/dev/qa report after check 10:
```

### D-01 (BLOCKING M3)

Asked of the MiniPay team: is the device credential + `WalletProof` transaction (General PRD
§6.3) acceptable, and is there a supported way to verify the connected address without
message signing?

- Answer and date:
- Effect on the design:
