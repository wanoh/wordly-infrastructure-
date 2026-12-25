# Treasury runbook (finance and ops)

Players buy gem packs in MiniPay by sending stablecoins (USDm, USDC, USD₮) straight to the
**treasury**. The treasury is a Safe multisig on Celo. It is never a single key, and never the
relayer or any key the backend holds (General PRD §11.1; risk L14). The backend only *reads*
it: it never signs anything for the treasury. Every outgoing movement (a refund or a sweep)
is a Safe transaction that finance proposes and the owners sign.

| | Staging | Production |
|---|---|---|
| Network | Celo Sepolia (chain id 11142220) | Celo mainnet (chain id 42220) |
| Safe{Wallet} prefix | `celo-sep:` | `celo:` |
| Money | Test stablecoins only | Real money |
| Backend setting | `TREASURY_ADDRESS` (staging env group) | `TREASURY_ADDRESS` (production env group) |

Checked 2026-12-25 against Safe's official sources:
- **App support.** Safe{Wallet} (app.safe.global) lists both networks, and each has a
  transaction service: `api.safe.global/tx-service/celo` and `…/celo-sep`. The source was
  the Safe config service chain list.
- **Contracts.** Safe **v1.4.1** is deployed at the canonical addresses on both chains:
  `SafeL2` singleton `0x29fcB43b46531BcA003ddC8FCB67FFE91900C762` and `SafeProxyFactory`
  `0x4e1DCf7AD4e460CfD30791CCC4F9c8a4f820ec67`. The source was the
  `safe-global/safe-deployments` registry, and both addresses have code on-chain.

---

## 1. Rules that always apply

1. **Threshold at least 2, at least 3 owners.** The default is 2-of-3, matching the
   governance Safe rule in the Contracts PRD §8. Each owner is a different person, on a
   different device. Use hardware wallets for production.
2. **One Safe per network, for the treasury only.** Do not reuse the governance or ops Safe
   that holds contract roles.
3. **The backend checks this at boot.** With `TREASURY_CHECK=safe` (the default in staging
   and production), the API and worker read the treasury on-chain. They refuse to start if
   it is not a Safe, or if its threshold is below `TREASURY_MIN_THRESHOLD` (default 2; it
   cannot be lower in production). The boot log shows
   `treasury: {kind: 'safe', version, threshold, owners}`. It logs counts only, never owner
   addresses.
4. **Never copy an address from chat, email or a block explorer's "recent" list.** Address
   poisoning is common on stablecoin chains. Take addresses from this runbook's records, the
   order record, or the Safe app's address book. Then check the first 6 and last 4
   characters with a second person.
5. **Keep a little CELO in the wallet of each owner who executes transactions.** The last
   signer pays the network fee to execute.

## 2. Create the treasury Safe

Create the Sepolia Safe first, then repeat the steps on mainnet.

1. Each owner prepares a wallet on the target network. For mainnet, use a hardware wallet
   connected to Safe{Wallet}.
2. One owner opens app.safe.global → **Create account**, and chooses **Celo Sepolia**
   (staging) or **Celo** (production).
3. Add the owners and set the threshold to **2 of 3** or higher. Name it
   `Wordplay treasury (staging)` or `Wordplay treasury (production)`.
4. Review and create. Creating the Safe is one transaction from the creating owner.
5. Record the following in the table in §8:
   - the Safe address;
   - the owners (who holds which device; no private details);
   - the threshold;
   - the creation transaction hash;
   - the date.
6. **Test it before any player can pay.**
   - Send a small amount (e.g. 1.00 USDC) to the Safe from a team wallet.
   - Send it back with a Safe transaction that two owners sign.
   - This proves receiving, signing and executing all work.
7. Give the address to engineering. They set it in the env group:
   - `TREASURY_ADDRESS`;
   - `PAYMENT_TOKENS_JSON` (the token list in `backend/.env.example`);
   - optionally `MINIPAY_ADD_CASH_DEEPLINK`.

   Then they redeploy and confirm the boot log line `payment tokens` with `state: verified`
   and the expected Safe threshold.
8. Run the MiniPay payment checks in `miniPayApp/QA.md`, checks 27–33 (MINI-008, MINI-009),
   with **each** of USDm, USDC and USD₮ on Sepolia. The Safe's balance should grow by
   exactly each order's amount.

## 3. Refunds

Refunds follow Backend PRD §10 and decision D-11. There are three steps, and two different
people must make the decisions:

| Step | Who | What happens |
|---|---|---|
| Request | Support | Opens a refund for the order: the reason, and the amount of gems to take back |
| Approve or reject | Finance (not the requester) | Approval takes the gems back from the player's *purchased* gems. If the player has already spent them, the system refuses, and finance either rejects or approves a smaller amount |
| Execute and record | Finance | Sends the money back from the Safe, then records the transaction hash on the refund |

Until the admin app ships (milestone M9), engineering runs the request, approve and record
steps from finance's written decision. The decision must include: order id, gems to reverse,
refund amount and token, and the approver's name. Every step is written to the audit log.

To send the money back:

1. Read the order's **token**, **amount** and **payer address** from the order record. The
   payer is the wallet that paid. **Refund only to that address**, never to an address the
   player sends in a message.
2. In Safe{Wallet}: **New transaction → Send tokens**. Choose the order's token. The
   recipient is the payer address. The amount is the agreed refund: the full amount for a
   full refund.
3. Check the recipient with a second person (rule 4). Collect the signatures and execute.
4. Copy the transaction hash and give it to engineering to record on the refund (method
   `onchain`). If the money is returned by other means, or not at all, record method
   `none` with a note instead.

Orders under **review** (underpaid, late, from another wallet, or reused) also have their
money in the Safe. Support decides, with finance, whether to complete the purchase or
refund it. Underpaid amounts are never completed partially.

## 4. Sweeps (moving money out of the treasury)

Sweeps move revenue to the company's off-ramp or exchange account, or to a cold Safe.

1. **Destinations come from an approved list only.** Finance keeps the list, and each
   address is approved by two people when it is first added. Test every new destination
   with a small amount first.
2. **Leave a float for refunds:** keep at least the last 30 days of refunds, per token.
3. Make one Safe transaction per token: **Send tokens**, to the approved destination, for
   the amount. Two owners sign it.
4. Record the date, token, amount, destination label and transaction hash in the finance
   ledger.

Sweeps and refunds do not affect payment checking. The backend only looks at money coming
*into* the treasury.

## 5. Monthly reconciliation

1. Export the Safe's incoming transfers for the month, per token. Use Safe{Wallet} →
   Transactions → History, or the block explorer.
2. Compare them with the month's fulfilled orders plus the orders under review. Every
   incoming transfer should be either:
   - a fulfilled order;
   - a reviewed order;
   - an entry in the **unmatched payments** queue (money with no order, or more than one
     possible order). Support resolves these.
3. Compare the outgoing transfers with recorded refunds and sweeps. Anything else is an
   incident (§7).

## 6. Changing the treasury (rotation)

Each order remembers the treasury it was quoted with, so a payment to the old Safe for an
older order is still checked correctly. But the background scan that catches payments
whose hash never reached the server only watches the **current** treasury. So:

1. Create and test the new Safe (§2).
2. Change `TREASURY_ADDRESS` and redeploy. New orders now quote the new Safe.
3. Keep the old Safe working for at least **24 hours**, which is much longer than the
   15-minute order lifetime plus the 30-minute review window.
4. During those 24 hours, and once more at the end, compare the old Safe's incoming
   transfers with the orders (§5, step 2). Add any transfer that has no order to support's
   queue by hand.
5. Sweep the old Safe to the new Safe (§4). Keep the old Safe and its owners. Do not
   abandon it: late payments can still arrive.

To change owners or the threshold without moving money, use Safe{Wallet} → Settings →
Setup. This is a Safe transaction like any other. The threshold must stay at least 2. The
backend reads it again at the next deploy or restart.

## 7. Incidents

- **An owner's device is lost, or a key may be compromised.** The other owners immediately
  replace that owner (Settings → Setup → Replace owner). With 2-of-3, the two remaining
  owners can do this. Then review the Safe's queued and recent transactions.
- **Money left the Safe without a recorded refund or sweep.** Freeze sweeps, tell
  engineering and leadership, and start the incident process.
- **The API will not start with "payment config (tokens or treasury) does not match the
  chain".** The treasury setting points at something that is not a Safe, or the threshold
  is below the minimum. Fix the setting or the Safe. Never set `TREASURY_CHECK=off` outside
  local development.

## 8. Records

| Network | Safe address | Threshold | Owners (roles) | Created (tx, date) | Tested |
|---|---|---|---|---|---|
| Celo Sepolia | *to create* | | | | |
| Celo mainnet | *to create* | | | | |
