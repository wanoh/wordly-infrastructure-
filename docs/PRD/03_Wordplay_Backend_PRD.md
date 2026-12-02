# Wordplay Backend — Component PRD (v1.1)

Workspace: `backend/` · Depends on: `shared/schemas`, `shared/game-engine`, `shared/contracts` · Parent: `00_Wordplay_General_PRD.md`

The backend is the system of record for identity, profiles, games, matches, gems, purchases, subscriptions, inventory, achievements, admin and chain integration. Every state change goes through it.

---

## 1. Stack (pin exact versions at install; check current stable)

| Concern | Choice |
|---|---|
| Runtime | Node.js current LTS, TypeScript strict, ESM |
| HTTP | Express 5, `helmet`, `cors` (allowlist), `cookie-parser`, `compression` |
| Validation | Zod schemas from `@wordplay/schemas` for every request and response |
| DB | PostgreSQL 16+, Drizzle ORM + `drizzle-kit` migrations, `pg` pool |
| Cache / coordination | Redis 7 (`ioredis`) |
| Realtime | Socket.IO 4 + `@socket.io/redis-adapter` |
| Jobs | BullMQ (deadlines, reconciliation, indexer, relayer, reminders, retention) |
| Chain | viem (Celo chain definitions; CIP-64 fee-currency txs parsed correctly) |
| Identity provider (web) | Provider server SDK behind `WebIdentityProvider` adapter (default Privy) |
| Logging / tracing | pino (redaction), OpenTelemetry, request IDs |
| Rate limit | `express-rate-limit` + Redis store; socket limiter in Redis |
| Tests | Vitest, supertest, Testcontainers (Postgres, Redis), socket.io-client |
| API docs | OpenAPI 3.1 generated from Zod (`@asteasolutions/zod-to-openapi`) at `/v1/openapi.json` (non-prod) |

Process types from one codebase: `api` (HTTP + Socket.IO), `worker` (BullMQ processors), `indexer` (chain event poller). Selected by `PROCESS_TYPE` env.

## 2. Module layout

```
backend/src/
  app.ts, server.ts, worker.ts, indexer.ts
  config/            env schema (zod), feature flags loader
  infra/             db, redis, queue, logger, telemetry, viem clients
  http/              middleware: requestId, auth, csrf, rateLimit, idempotency, errors, validate
  modules/
    identity/        players, sessions, devices, wallets, auth strategies, linking
    profiles/        profile CRUD, moderation filters, public profiles, reports
    games/           catalogue, words, daily schedule, sessions, guesses, stats
    realtime/        socket server, room + match handlers, presence
    matches/         room + match domain services (used by realtime and REST)
    economy/         gem accounts, ledger service, reward rules
    commerce/        products, orders, payment verification, reconciliation, refunds
    subscriptions/   plans, passes, entitlements, usage counters
    inventory/       cosmetics, ownership, equip
    achievements/    rules engine, awards, attestation queueing
    blockchain/      contract registry, indexer, relayer, tx monitor
    admin/           admin auth, admin routes, audit
    analytics/       event emitter (first-party)
  jobs/              BullMQ processors
  db/schema/*.ts     Drizzle schema; db/migrations/
  test/
```

Rules: route handlers call services; services own transactions; only `economy/ledger.service.ts` may change gem balances; only `subscriptions/entitlements.service.ts` answers entitlement questions; no module imports another module's repository directly.

## 3. Configuration (env, validated at boot — fail fast)

`NODE_ENV, PROCESS_TYPE, PORT, PUBLIC_API_ORIGIN, ALLOWED_ORIGINS, COOKIE_DOMAIN, DATABASE_URL, REDIS_URL, SESSION_SECRET, DEVICE_CRED_PEPPER, PLAYER_REF_SECRET, CHAIN_ID (42220|11142220), RPC_URL_PRIMARY, RPC_URL_FALLBACK, TREASURY_ADDRESS, PAYMENT_TOKENS_JSON, PAYMENT_CONFIRMATIONS, WALLET_PROOF_ADDRESS, ACHIEVEMENT_REGISTRY_ADDRESS, RELAYER_SIGNER (kms|env), RELAYER_KMS_KEY_ID, RELAYER_DAILY_BUDGET_WEI, WEB_IDP_APP_ID, WEB_IDP_VERIFICATION_KEY, WEB_IDP_APP_SECRET, PSP_WEBHOOK_SECRET, MINIPAY_ADD_CASH_DEEPLINK, DAILY_TZ (default UTC), LOG_LEVEL`.

At boot (api + worker): for each payment token, read `decimals()` and `symbol()` on-chain and assert they match config; refuse to start on mismatch. Assert contract bytecode exists at configured addresses.

## 4. Data model (PostgreSQL)

Conventions: UUID v7 PKs; `timestamptz`; token amounts `numeric(78,0)` serialized as decimal strings; gem amounts `bigint`; lowercase hex addresses stored as `citext` with check constraint `^0x[0-9a-f]{40}$`; soft-delete only where stated.

### 4.1 Identity
- `players(id, public_handle unique, status[active|suspended|deleted], created_at, deleted_at)`
- `player_profiles(player_id PK/FK, nickname, nickname_norm unique, bio varchar(160), avatar_item_id null, country_code char(2) null, language, visibility[public|private], moderation_status[ok|pending|hidden], updated_at)`
- `auth_identities(id, player_id, provider[minipay|privy|...], provider_subject, created_at, unique(provider, provider_subject))`
- `wallets(id, player_id, chain_id, address, wallet_type[minipay_eoa|smart_account], verification[asserted|provider_verified|onchain_verified], verified_at, verified_ref, linked_at, unlinked_at)`; partial unique `(chain_id, address) where unlinked_at is null`
- `devices(id, player_id, wallet_id, credential_hash, trust[asserted|verified], created_at, last_seen_at, revoked_at, revoke_reason)`
- `sessions(id, player_id, device_id null, token_hash unique, channel[minipay|web|admin], created_at, last_seen_at, expires_at, revoked_at)`
- `wallet_challenges(id, address, chain_id, purpose[device_proof|link_wallet], challenge bytea(32) unique, link_id null, expires_at, consumed_at, tx_hash unique null)`
- `wallet_links(id, initiator_player_id, code_hash, status[pending|claimed|completed|expired|rejected], target_address null, expires_at, completed_at)`
- `consents(id, player_id, kind[terms|privacy|onchain_publish|analytics], version, granted_at, revoked_at)`

### 4.2 Games
- `games(id text PK e.g. 'classic5', name, word_length, max_attempts, modes text[], min_tier, config jsonb, active)`
- `word_lists(id, language, kind[answer|allowed], version, checksum, license, source, created_at)`
- `words(id, list_id, word, unique(list_id, word))`
- `daily_challenges(id, game_id, language, puzzle_date date, word_id, created_at, unique(game_id, language, puzzle_date))`
- `game_sessions(id, player_id, game_id, mode[daily|practice|match], daily_challenge_id null, match_id null, answer_word_id, word_length, max_attempts, status[active|won|lost|expired|abandoned], attempts_used, started_at, ended_at, expires_at null, version int)`; partial unique `(player_id, daily_challenge_id) where mode='daily'`
- `guesses(id, session_id, attempt_no, guess, feedback text /* e.g. "CPAAC" */, client_guess_id uuid, created_at, unique(session_id, attempt_no), unique(session_id, client_guess_id))`
- `player_stats(player_id, game_id, played, won, current_streak, max_streak, guess_distribution int[], last_daily_date, updated_at)` (projection, rebuilt from sessions)

### 4.3 Multiplayer
- `rooms(id, code char(6), invite_token_hash, host_player_id, game_id, capacity, status[open|in_match|closed|expired], settings jsonb, theme_item_id null, created_at, expires_at)`; partial unique `code where status in ('open','in_match')`
- `room_members(room_id, player_id, role[host|player], ready bool, joined_at, left_at, PK(room_id, player_id))`
- `matches(id, room_id, game_id, answer_word_id, status[pending|active|completed|aborted], config jsonb /* snapshot */, seq bigint, starts_at, deadline_at, ended_at, result jsonb, version)`
- `match_players(match_id, player_id, session_id, status[active|solved|failed|disconnected|forfeited], attempts_used, solved_at, rank, PK(match_id, player_id))`
- `match_events(id, match_id, seq, type, payload jsonb, created_at, unique(match_id, seq))`

### 4.4 Economy
- `gem_accounts(player_id PK, purchased bigint ≥0, earned bigint ≥0, promo bigint ≥0, updated_at)` — CHECK constraints enforce non-negative.
- `gem_transactions(id, player_id, type[purchase_credit|reward_credit|promo_credit|spend|refund_reversal|admin_adjustment], total bigint signed, idempotency_key unique, reference_type, reference_id, reverses_id null, actor_type[system|admin|player], actor_id, created_at)`
- `gem_ledger_entries(id, transaction_id, player_id, bucket[purchased|earned|promo], amount bigint signed, created_at)`
- DB trigger: reject `UPDATE`/`DELETE` on `gem_transactions` and `gem_ledger_entries`.
- Invariant (nightly check job): for each player, `sum(entries by bucket) == gem_accounts.bucket`.
- `reward_rules(id, key unique, gems, bucket, period[day|week|lifetime], cap_per_period, conditions jsonb, active)`
- `reward_claims(id, player_id, rule_id, period_key, transaction_id, unique(player_id, rule_id, period_key))`

### 4.5 Commerce
- `gem_products(id, sku unique, gems, bonus_gems, price_minor int, currency 'USD', active, sort)`
- `purchase_orders(id, player_id, kind[gem_pack|subscription], product_ref, price_minor, currency, channel[minipay|web], rail[erc20|psp], chain_id, token_address, token_symbol, token_decimals, amount_units numeric(78,0), treasury_address, payer_address, status[created|submitted|confirming|paid|fulfilled|failed|expired|review|refunded], tx_hash unique null, psp_ref unique null, idempotency_key unique, created_at, expires_at, paid_at, fulfilled_at)`
- `purchase_events(id, order_id, type, data jsonb, created_at)`
- `used_payment_txs(chain_id, tx_hash, log_index, order_id, PK(chain_id, tx_hash, log_index))` — prevents reuse of one transfer for two orders.
- `refund_records(id, order_id, gems_reversed, method[onchain|psp|none], refund_tx_hash null, status[requested|approved|executed|rejected], reason, requested_by, approved_by, created_at)`

### 4.6 Subscriptions
- `subscription_plans(id[explorer|plus|champion], name, rank)`
- `plan_versions(id, plan_id, version, price_minor, currency, period_days, active_from, active_to, unique(plan_id, version))`
- `plan_features(plan_version_id, feature_key, value jsonb, PK(plan_version_id, feature_key))`
- `subscriptions(id, player_id, plan_version_id, status[pending|active|grace|expired|cancelled|refunded], period_start, period_end, grace_until, reminders_enabled, created_at, updated_at)`; partial unique `(player_id) where status in ('active','grace')`
- `subscription_periods(id, subscription_id, order_id, starts_at, ends_at, days, source[purchase|upgrade_conversion|admin_grant])` — stacked periods
- `subscription_events(id, subscription_id, type, data jsonb, created_at)`
- `usage_counters(player_id, feature_key, period_key, count, PK(player_id, feature_key, period_key))`

Explorer is implicit (no row); its features come from the active Explorer `plan_version`.

### 4.7 Cosmetics, achievements, chain, ops
- `cosmetic_items(id, sku unique, category, name, description, preview_asset, price_gems null, min_tier, source_rule[shop|achievement|subscription], available_from, available_to, active)`
- `player_inventory(player_id, item_id, source[purchase|achievement|subscription|grant], acquired_at, transaction_id null, PK(player_id, item_id))`
- `equipped_items(player_id, slot, item_id, PK(player_id, slot))`
- `achievements(id, key unique, name, description, icon, onchain_eligible, repeatable, period[none|season|month], active)`, `achievement_rules(id, achievement_id, version, rule jsonb)`
- `player_achievements(id, player_id, achievement_id, period_key, awarded_at, evidence jsonb, unique(player_id, achievement_id, period_key))`
- `achievement_attestations(id, player_achievement_id unique, claim_id bytea(32) unique, player_ref bytea(32), subject_address null, status[queued|submitted|confirmed|failed|revoked|skipped], chain_tx_id null, attempts, last_error)`
- `contract_deployments(id, chain_id, name, version, address, abi_hash, deploy_block, deploy_tx, active, unique(chain_id, name, version))`
- `chain_transactions(id, chain_id, purpose, from_address, to_address, nonce, tx_hash, status[pending|mined|confirmed|failed|replaced], payload jsonb, attempts, last_error, created_at, updated_at)`
- `chain_events(id, chain_id, address, block_number, block_hash, tx_hash, log_index, event_name, args jsonb, removed bool, unique(chain_id, tx_hash, log_index))`
- `indexer_cursors(chain_id, stream, last_block, PK(chain_id, stream))`
- `admin_users(id, email unique, role[owner|ops|finance|support|moderator], mfa_secret_enc, active)`, `audit_logs(id, actor_type, actor_id, action, target_type, target_id, before jsonb, after jsonb, request_id, ip_hash, created_at)`
- `moderation_reports(id, reporter_player_id, target_player_id, field, reason, status[open|actioned|dismissed], handled_by, created_at)`
- `feature_flags(key PK, value jsonb, updated_by, updated_at)`
- `idempotency_records(key, scope, player_id, request_hash, status[in_progress|done], response_code, response_body jsonb, created_at, PK(scope, player_id, key))`

## 5. API

Base path `/v1`. JSON only. Every response body validated against its Zod schema in non-production. Error envelope:

```json
{ "error": { "code": "ROOM_FULL", "message": "Human readable", "details": {}, "requestId": "..." } }
```

Common codes: `UNAUTHENTICATED, FORBIDDEN, VALIDATION_FAILED, NOT_FOUND, CONFLICT, RATE_LIMITED, IDEMPOTENCY_CONFLICT, PROOF_REQUIRED, WALLET_CONFLICT, ENTITLEMENT_REQUIRED, LIMIT_REACHED, NOT_IN_WORD_LIST, INVALID_GUESS_LENGTH, SESSION_FINISHED, DAILY_ALREADY_PLAYED, ROOM_FULL, ROOM_CLOSED, INSUFFICIENT_GEMS, ITEM_NOT_OWNED, ORDER_EXPIRED, PAYMENT_MISMATCH, PAYMENT_PENDING, TX_ALREADY_USED, CHAIN_UNAVAILABLE, MAINTENANCE`.

Headers: `Idempotency-Key` (UUID) **required** on all POSTs that create orders, sessions, spends, claims; `X-Request-Id` echoed; CSRF header `X-CSRF-Token` on cookie-authenticated state changes.

### 5.1 Identity
| Method & path | Auth | Request | Response / notes |
|---|---|---|---|
| POST /auth/minipay/session | none | `{address, chainId}` + device cookie | `200 {player, session}` + cookies, or `409 PROOF_REQUIRED {challengeEndpoint}` |
| POST /auth/minipay/proof/challenge | none | `{address, chainId, purpose, linkCode?}` | `{challengeId, challenge, contract, chainId, expiresAt}` |
| POST /auth/minipay/proof/complete | none | `{challengeId, txHash}` | `202 {status: confirming}` → poll; on success sets device + session cookies |
| GET /auth/minipay/proof/:challengeId | none | — | `{status: pending|confirmed|failed, reason?}` |
| POST /auth/web/session | Bearer provider token | — | `{player, session}`; verifies token, fetches smart-account address via provider server API |
| POST /auth/logout | session | — | revokes session |
| GET /me | session | — | `{player, profile, wallets[], entitlements, gems, subscription, flags}` |
| POST /wallets/link/start | web session | — | `{linkCode, deeplink, qrPayload, expiresAt}` |
| POST /wallets/link/claim | none (MiniPay) | `{linkCode, address, chainId}` | returns a `link_wallet` challenge; completed via proof/complete |
| DELETE /wallets/:id | session | — | refused for last wallet |

Session: opaque 256-bit token, stored hashed; cookie `wp_session` httpOnly, Secure, SameSite=Lax, Domain=`COOKIE_DOMAIN`, 30-day sliding expiry. Device credential cookie `wp_device` httpOnly, Secure, SameSite=Lax, 400-day max-age. CSRF: double-submit token cookie `wp_csrf` (readable) + `X-CSRF-Token` header, plus Origin check.

### 5.2 Profile
`GET /profile`, `PATCH /profile {nickname?, bio?, avatarItemId?, countryCode?, language?, visibility?}`, `GET /players/:handle` (public view respects visibility), `POST /reports {targetHandle, field, reason}`, `POST /me/export` (async JSON export), `POST /me/delete` (30-day grace, then anonymize).

Nickname: NFKC normalize, lowercase for uniqueness, 3–20 chars `[\p{L}\p{N}_ .-]`, blocklist (slurs, "minipay", "opera", "celo", "admin", "support", "official"), confusable check. Bio: ≤160 chars, strip control chars, reject URLs, emails, phone numbers.

### 5.3 Games
| Method & path | Notes |
|---|---|
| GET /games | public catalogue incl. `minTier` |
| GET /challenges/today?gameId= | `{challengeId, puzzleDate, wordLength, maxAttempts, nextResetAt, played: bool}`; `Cache-Control: private, no-store` |
| POST /sessions `{gameId, mode}` | daily: returns existing session if any; practice: checks `practice.daily_limit` via usage counter atomically |
| GET /sessions/active | resume list |
| GET /sessions/:id | `{status, guesses[{guess, feedback}], attemptsLeft, answer?}` — answer only when finished |
| POST /sessions/:id/guesses `{guess, clientGuessId}` | `{attemptNo, feedback, status, answer?, rewards?[], stats?}`; row lock on session; `NOT_IN_WORD_LIST` does not consume an attempt |
| GET /stats/me?gameId= | basic or advanced per entitlement |
| GET /matches/history?cursor= | window per entitlement |

### 5.4 Rooms & matches (REST part)
`POST /rooms {gameId, settings}` (checks `rooms.create_daily_limit`), `POST /rooms/join {code}|{inviteToken}`, `GET /rooms/:id`, `POST /rooms/:id/leave`, `POST /rooms/:id/close` (host), `GET /matches/:id` (participants only; answer only when completed).

### 5.5 Economy, shop, inventory
`GET /economy/balance`, `GET /economy/ledger?cursor=`, `POST /rewards/:ruleKey/claim` (for explicit daily tasks; most rewards auto-grant), `GET /shop/gem-products`, `GET /shop/cosmetics`, `POST /shop/cosmetics/:itemId/buy` (spend + grant atomically), `GET /inventory`, `PUT /inventory/equipped {slot, itemId|null}`.

### 5.6 Payments
| Method & path | Notes |
|---|---|
| GET /payments/options?channel= | accepted tokens `{symbol, address, decimals}` for current chain, treasury, confirmations, `addCashDeeplink` |
| POST /purchases `{kind, productId|planVersionId, tokenSymbol}` | creates order, returns `{orderId, chainId, token, to, amountUnits, expiresAt}`; player must have an `onchain_verified` or `asserted` MiniPay wallet; payer = that wallet |
| POST /purchases/:id/submit `{txHash}` | idempotent; sets `submitted`; enqueues verification |
| GET /purchases/:id | status for polling |
| POST /payments/webhooks/:psp | raw body, signature verified, event id dedup (web rail) |

### 5.7 Subscriptions
`GET /subscriptions/plans` (public, current versions + features), `GET /subscriptions/me` (`{plan, status, periodEnd, graceUntil, queuedPeriods, remindersEnabled}`), `POST /subscriptions/checkout {planVersionId, tokenSymbol}` (creates order kind=subscription; computes upgrade conversion), `POST /subscriptions/me/cancel` (disables reminders; no auto-renew exists), `POST /subscriptions/me/refund-request`.

### 5.8 Achievements
`GET /achievements`, `GET /me/achievements`, `PUT /me/consents/onchain {granted}`.

### 5.9 Admin (`/v1/admin`, separate session channel=admin, MFA, role-checked, audited)
Words & schedule (upload list with checksum, generate schedule, view upcoming only for `owner`), games, gem products, cosmetics, plans/versions/features, flags, players (search by handle/wallet, suspend), ledger view + adjustment (two-person approval over threshold), orders + review queue + refunds, subscriptions (grant/extend), moderation queue, matches (integrity view), contracts registry, relayer status, attestation queue, metrics.

### 5.10 Health
`GET /health/live`, `GET /health/ready` (DB, Redis; chain reported but not fatal).

## 6. Identity & auth logic

### 6.1 `MiniPayAuthStrategy` (default, D-01)
```
session(address, chainId, deviceCookie):
  assert chainId == CHAIN_ID; normalize address
  wallet = findActiveWallet(chainId, address)
  if !wallet:
     tx: create player, profile stub, wallet(asserted, minipay_eoa), device(asserted), auth_identity(minipay, address)
     return session + set wp_device
  device = verifyDevice(deviceCookie, wallet)        // constant-time hash compare
  if device && !device.revoked: return session
  return 409 PROOF_REQUIRED
```
Rate limits: 10 session attempts / IP / min; 5 / address / min.

### 6.2 Wallet proof
- Challenge = 32 random bytes; stored with address, purpose, 10-minute expiry.
- `proof/complete(challengeId, txHash)`: fetch receipt (retry until N confirmations or 5 min) → require `status=success`, `to == WALLET_PROOF_ADDRESS`, a `Proved(account, challenge)` log from that contract with `account == challenge.address` and matching challenge, tx not previously used → mark challenge consumed, wallet `onchain_verified`, create/verify device, issue session.
- The indexer also watches `Proved` events so a lost client still completes.

### 6.3 Web strategy
Verify provider access token (signature, issuer, audience, expiry) → provider user id → fetch user's smart-account address(es) from provider server API → upsert auth_identity + wallet(`provider_verified`, smart_account). Never accept an address from the client body.

### 6.4 Squatting defence
If a wallet that has `asserted` devices becomes `onchain_verified` from a **different** device, revoke the other asserted devices and their sessions, flag the player for review if it has purchases or > N achievements. Audit every revocation.

### 6.5 Linking
`link/start` (web player) → `link/claim` (MiniPay, returns `link_wallet` challenge) → proof complete → if target address has no active Player (or Player has no sessions/ledger/game history) → attach wallet to initiator, migrate nothing; else `WALLET_CONFLICT`.

## 7. Game engine integration
- `@wordplay/game-engine` exposes pure functions: `normalize(input, locale)`, `evaluate(guess, answer)`, `nextState(state, event)`, `rank(players)`. No I/O.
- Word lists loaded into memory (Set) at boot per `(language, kind, version)`; hot-reload on admin publish via Redis pub/sub.
- Answer resolution only inside `games` and `matches` services; answer column never selected in DTO mappers (mapper unit tests assert no `answer` key unless finished).
- Daily schedule generator: admin command `schedule:generate --game classic5 --from DATE --days 90` uses `crypto.randomInt` shuffle excluding answers used in the last 365 days.

## 8. Realtime (Socket.IO, namespace `/play`)

Handshake: cookie session verified exactly like REST; reject otherwise. One socket may join one room at a time.

Envelope for all server events: `{type, roomId, matchId?, seq, serverTime, payload}`. Client events use acks `{ok: true, data} | {ok: false, error: {code}}`.

| Client → server | Payload | Behaviour |
|---|---|---|
| `room:join` | `{roomId}` | must be a room member (joined via REST) |
| `room:ready` | `{ready}` | when all members ready and room full → host may `match:start` |
| `match:start` | `{roomId}` | host only; creates match, schedules start (3 s countdown) and deadline job |
| `match:guess` | `{matchId, clientGuessId, guess}` | same logic as REST guess, plus match ranking |
| `match:resync` | `{matchId, lastSeq}` | returns full authoritative snapshot (own guesses + public opponent progress) |
| `room:leave` | `{roomId}` | |

| Server → client | Audience | Payload |
|---|---|---|
| `room:state` | room | members, ready flags, host, status |
| `match:countdown` | room | `{startsAt}` |
| `match:started` | room | `{wordLength, maxAttempts, deadlineAt}` |
| `match:guess_result` | guesser only | `{attemptNo, feedback, status}` |
| `match:progress` | room | `{playerHandle, attemptsUsed, status}` (no letters, no feedback) |
| `match:player_presence` | room | `{playerHandle, connected}` |
| `match:ended` | room | `{result[{handle, rank, attempts, solvedAt}], answer}` |

Concurrency: every match mutation runs in a DB transaction with `SELECT … FOR UPDATE` on the `matches` row, increments `seq`, writes `match_events`, then publishes via the Redis adapter. Deadlines and countdowns are BullMQ delayed jobs (idempotent: no-op if match already ended). Presence in Redis with TTL; disconnect does not end the match. Socket rate limit: 5 guesses / 2 s / player.

## 9. Economy service (only path to balances)

```
post(playerId, {type, entries:[{bucket, amount}], idempotencyKey, ref, actor}):
  BEGIN
   INSERT gem_transactions ... ON CONFLICT (idempotency_key) DO NOTHING RETURNING id
   if conflict: return existing transaction (and verify same payload hash, else IDEMPOTENCY_CONFLICT)
   INSERT gem_ledger_entries ...
   UPDATE gem_accounts SET bucket = bucket + amount ... WHERE player_id=$1 AND (bucket + amount) >= 0  -- per bucket
   if rowcount=0: ROLLBACK -> INSUFFICIENT_GEMS
  COMMIT
spend(playerId, total, key, ref): compute split promo→earned→purchased under FOR UPDATE on gem_accounts, then post()
```
Reward grants go through `reward_rules` + `reward_claims` (unique per period) in the same transaction. H2H win reward: capped per day and per opponent pair per day; no rewards for matches shorter than 20 s or where an opponent made 0 guesses.

## 10. Commerce: verification job (`payments.verify`)

```
load order FOR UPDATE; if status in (fulfilled, refunded) return
receipt = getTransactionReceipt(txHash) on CHAIN_ID (primary RPC, fallback RPC)
if not found -> retry with backoff up to 30 min, then status=review
require receipt.status == success
find Transfer log where log.address == order.token_address AND topics decode to (from, to, value)
require from == order.payer_address AND to == order.treasury_address AND value >= order.amount_units
require confirmations >= PAYMENT_CONFIRMATIONS
INSERT used_payment_txs (chain, hash, logIndex) -- unique, else TX_ALREADY_USED -> review
mark wallet onchain_verified (proof of control)
fulfill: gem_pack -> economy.post(purchase_credit, purchased bucket, key="order:"+id)
         subscription -> subscriptions.applyPaidPeriod(order)
status=fulfilled; purchase_events append
overpayment -> fulfil + record surplus for support; underpayment -> status=review (never partial credit)
```
Reconciliation job (every 5 min): scan `Transfer(to=treasury)` logs for configured tokens since cursor; match `submitted`/`created` orders without tx by `from` + token + exact amount + created_at ≤ block time ≤ expires_at + 30 min; single match → attach and verify; multiple/no match → review queue. Orders `created` past expiry → `expired` (late payments land in review, never lost).

Refunds: admin approves → `refund_reversal` ledger posting of the gems (fails if purchased bucket insufficient → finance decides) → on-chain refund executed from the treasury Safe by finance (outside backend), tx hash recorded.

## 11. Subscriptions service
- `entitlements(playerId)` → merge Explorer features with active/grace plan_version features; cached in Redis 60 s; invalidated on any subscription change.
- `requireFeature(key)` and `consumeLimit(key)` middlewares; `consumeLimit` does `INSERT … ON CONFLICT DO UPDATE SET count = count + 1 WHERE count < limit` atomically.
- `applyPaidPeriod(order)`: no active sub → new active period now; same plan → stack after current end (max 3 queued); upgrade → convert remaining days `floor(remainingDays × oldDailyPrice / newDailyPrice)` into the new plan and start the new paid period now; downgrade → queue at end.
- Jobs: hourly expiry transitions (active→grace→expired), in-app reminder flags at T-3 days, unequip subscription-sourced cosmetics at expiry.

## 12. Achievements & attestation
- Rules are evaluated on domain events (`session.finished`, `match.completed`, `streak.updated`). Award = insert `player_achievements` (unique) + optional reward + optional cosmetic grant in one transaction.
- If `onchain_eligible` and flag `attestations.enabled` and player consented and eligibility (verified wallet or account age ≥ 7 days): insert `achievement_attestations(queued)` with `player_ref = HMAC(PLAYER_REF_SECRET, playerId)`, `claim_id` computed exactly as the contract does (§ contracts PRD 4.2).
- Relayer job batches ≤ 50 queued attestations, checks `isAttested` first, sends `attestBatch`, tracks in `chain_transactions`; stops when `RELAYER_DAILY_BUDGET_WEI` is reached; alerts on low balance.

## 13. Blockchain module
- viem public clients (primary + fallback transport); wallet client for relayer using a KMS-backed custom account in staging/prod (env key only in local dev).
- Indexer process: per stream (`walletProof.Proved`, `achievement.*`, `treasury.transfers`) poll `getLogs` in ranges of ≤ 2 000 blocks from `indexer_cursors`, lag `PAYMENT_CONFIRMATIONS` blocks behind head, upsert `chain_events` idempotently; on detected reorg (block hash mismatch) rewind 50 blocks.
- Tx monitor: pending > 2 min → re-check; replace with higher fee only for relayer txs using same nonce; never auto-retry a tx that may have landed without first checking receipt and contract state.
- Chain outages surface as `CHAIN_UNAVAILABLE` only on chain-dependent endpoints (proof, purchases); games and gem spends keep working.

## 14. Security & operations
- Authz matrix enforced in middleware + service (defence in depth). Admin routes on a separate router with role checks.
- Rate limits: auth endpoints (IP + address), guesses (player), room join by code (IP + player: 10/min, lock 15 min after 20 failures), purchases (player: 10/hour).
- Logging: never log session tokens, device credentials, answers before match end, provider tokens, full IPs (hash with daily salt).
- Secrets via secret manager; key rotation runbooks for `SESSION_SECRET`, `DEVICE_CRED_PEPPER`, relayer key. `PLAYER_REF_SECRET` must never rotate (it would change on-chain pseudonyms) — back it up in two places.
- Backups: daily full + PITR; restore drill before M10.
- Metrics/alerts: API p95, 5xx rate, socket disconnect rate, match completion, ledger invariant failures (page), orders in `review` > 0 for 1 h, indexer lag > 120 blocks, relayer balance < threshold, proof failure rate.
- Data retention: guesses/sessions 400 days then aggregated; match_events 90 days; audit logs 2 years; deleted players anonymized (profile wiped, handle replaced, ledger kept with player_id).

## 15. Acceptance criteria (automated unless stated)
1. New MiniPay address gets player + session; same address on a new device without credential gets `PROOF_REQUIRED`; valid `Proved` tx grants session.
2. Web session is created only from a valid provider token; a forged address in any body field is ignored.
3. Answer never appears in any response or socket payload before the session/match ends (contract test scanning all DTOs).
4. Duplicate `clientGuessId` returns the original result; 2 concurrent guesses on one session never create two rows with the same `attempt_no`.
5. Daily: second session for same date returns the existing one; DB rejects a duplicate insert.
6. Two clients on two API nodes complete an H2H match; one disconnects for 30 s, resyncs and finishes; deadline job ends the match if both stall.
7. 100 parallel spends of the same idempotency key → one ledger transaction; 100 parallel distinct spends exceeding balance → no negative bucket.
8. A transfer tx hash cannot fulfil two orders; underpayment → `review`; wrong token / wrong recipient / failed tx → not fulfilled.
9. Pass stacking, upgrade conversion, grace and expiry produce the documented entitlements at each boundary (time-travel tests).
10. RPC down: daily/practice/match and cosmetic purchases with gems still work; purchases return `CHAIN_UNAVAILABLE` gracefully.
11. Ledger invariant job finds zero discrepancies after the full test suite.
