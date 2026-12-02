# Wordplay AdminApp — Component PRD (v1.1)

Workspace: `adminApp/` (new) · Milestone M9 · Depends on: backend `/v1/admin/*`, `shared/api-client`, `shared/schemas`

Internal operations console. Not public, not linked from player apps.

## 1. Stack & access
Next.js + Tailwind + TanStack Table. Hosted on a separate subdomain behind an IP allowlist or zero-trust proxy. Admin identity is separate from players: email + password + TOTP (or passkey) issued by backend, session channel `admin`, 8-hour expiry, re-auth for sensitive actions.

## 2. Roles

| Role | Can |
|---|---|
| owner | Everything incl. roles, view upcoming daily answers, feature flags |
| ops | Games, word lists, schedule (no answer view), cosmetics, flags, contracts registry, relayer, attestation queue |
| finance | Gem products, plans/prices, orders, review queue, refunds, ledger adjustments (second approver required above threshold) |
| support | Player lookup (by handle, wallet, order), view ledger/orders/subscriptions, grant pass extension ≤ 7 days, request refunds |
| moderator | Moderation queue, hide nickname/bio, suspend player |

## 3. Screens
Dashboard (metrics, alerts) · Players · Moderation queue · Orders + Review queue · Refunds · Ledger · Subscriptions · Plans & versions · Gem products · Cosmetics · Achievements · Games & word lists · Daily schedule · Feature flags · Contracts & relayer · Attestations · Audit log.

## 4. Requirements
Every mutation shows a confirmation with before/after and writes an audit record; two-person approval for ledger adjustments over the configured threshold and for refunds; CSV export for finance reconciliation; no hard deletes.

## 5. Before M9
Seed and operate through backend CLI scripts: `seed:plans`, `seed:products`, `seed:cosmetics`, `words:import`, `schedule:generate`, `admin:create`.
