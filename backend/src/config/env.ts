import { Address, ChainId, LEGAL_DOCUMENT_VERSIONS, PaymentTokenView } from '@wordplay/schemas';
import { z } from 'zod';

const secret = z.string().min(32, 'must be at least 32 characters');

/** A wei amount: decimal digits on the wire, bigint in code (CLAUDE.md rule 6). */
const wei = z
  .string()
  .regex(/^\d{1,78}$/u, 'must be a whole number of wei')
  .transform((v) => BigInt(v));

const origin = z.url().refine((value) => new URL(value).origin === value, {
  error: 'must be a bare origin like https://mini.example.com (no path or trailing slash)',
});

const originList = z
  .string()
  .transform((value) =>
    value
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean),
  )
  .pipe(z.array(origin).min(1, 'at least one origin is required'));

/**
 * `PAYMENT_TOKENS_JSON` (Backend PRD §3): accepted stablecoins per chain id, in preference
 * order, e.g. `{"11142220":[{"symbol":"USDm","address":"0x…","decimals":18}]}`. Decimals are
 * asserted against the contracts at boot (CLAUDE.md rule 6).
 */
const paymentTokens = z
  .string()
  .transform((value, ctx) => {
    try {
      return JSON.parse(value) as unknown;
    } catch {
      ctx.addIssue({ code: 'custom', message: 'must be JSON' });
      return z.NEVER;
    }
  })
  .pipe(
    z
      .record(z.string().regex(/^\d+$/u, 'keys are chain ids'), z.array(PaymentTokenView))
      .superRefine((byChain, ctx) => {
        for (const [chain, tokens] of Object.entries(byChain)) {
          const dup = (values: string[]) => new Set(values).size !== values.length;
          if (dup(tokens.map((t) => t.symbol)) || dup(tokens.map((t) => t.address))) {
            ctx.addIssue({ code: 'custom', path: [chain], message: 'duplicate token' });
          }
        }
      }),
  );

const timeZone = z.string().refine(
  (tz) => {
    try {
      new Intl.DateTimeFormat('en', { timeZone: tz });
      return true;
    } catch {
      return false;
    }
  },
  { error: 'must be an IANA time zone' },
);

/**
 * Backend PRD §3. Variables for later milestones (chain, payments, identity provider,
 * relayer) are added to this schema when those milestones start, never before.
 */
export const EnvSchema = z
  .object({
    NODE_ENV: z.enum(['development', 'test', 'production']).default('development'),
    /**
     * Where this instance runs. Staging runs NODE_ENV=production but keeps contract
     * checks on (response validation, /v1/openapi.json); only `production` drops them.
     */
    DEPLOY_ENV: z.enum(['local', 'staging', 'production']).default('local'),
    /** Deployed commit; defaults to Render's RENDER_GIT_COMMIT (see loadConfig). */
    APP_VERSION: z.string().min(1).default('dev'),
    PROCESS_TYPE: z.enum(['api', 'worker', 'indexer']).default('api'),
    /**
     * Also run the BullMQ worker inside the `api` process. For hosts without a background
     * worker (Render free tier, staging only: DECISIONS_LOG M1-9 / M4-1). Production runs
     * a separate `worker` process.
     */
    WORKER_IN_API: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    /**
     * Also run the chain indexer inside the `api` process (staging on Render's free tier,
     * like WORKER_IN_API). Production runs a separate `indexer` process.
     */
    INDEXER_IN_API: z
      .enum(['true', 'false'])
      .default('false')
      .transform((v) => v === 'true'),
    PORT: z.coerce.number().int().min(1).max(65535).default(4000),
    /**
     * Reverse-proxy hops in front of the API (Express `trust proxy`). 0 = use the socket
     * address. Wrong values let clients spoof their IP for rate limits: verify per host.
     */
    TRUST_PROXY: z.coerce.number().int().min(0).max(5).default(0),
    PUBLIC_API_ORIGIN: origin,
    ALLOWED_ORIGINS: originList,
    COOKIE_DOMAIN: z.string().min(1),
    DATABASE_URL: z.url({ protocol: /^postgres(ql)?$/ }),
    REDIS_URL: z.url({ protocol: /^rediss?$/ }),
    SESSION_SECRET: secret,
    DEVICE_CRED_PEPPER: secret,
    PLAYER_REF_SECRET: secret,
    /** Sliding session lifetime (Backend PRD §5.1: 30 days). */
    SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(60)
      .default(30 * 24 * 60 * 60),
    /** Minimum gap between sliding-expiry writes for one session (limits DB writes). */
    SESSION_TOUCH_SECONDS: z.coerce.number().int().min(0).default(300),
    CHAIN_ID: z.coerce.number().pipe(ChainId),
    /** Deployed `WalletProof` (M3-0). Unset → challenge endpoints answer CHAIN_UNAVAILABLE. */
    WALLET_PROOF_ADDRESS: Address.optional(),
    /** JSON-RPC endpoint for CHAIN_ID (required with WALLET_PROOF_ADDRESS). */
    CHAIN_RPC_URL: z.url({ protocol: /^https?$/u }).optional(),
    /** Second JSON-RPC endpoint, used when CHAIN_RPC_URL fails (Backend PRD §10). */
    CHAIN_RPC_URL_FALLBACK: z.url({ protocol: /^https?$/u }).optional(),
    /** Deployed `AchievementRegistry` (M7-1). Unset → the indexer skips its stream. */
    ACHIEVEMENT_REGISTRY_ADDRESS: Address.optional(),
    /**
     * Relayer (Backend PRD §12–13): who signs `attestBatch`. Unset → no relayer. `kms` =
     * AWS KMS secp256k1 key (staging, production; DECISIONS_LOG M1-9); `env` =
     * RELAYER_PRIVATE_KEY, local development only.
     */
    RELAYER_SIGNER: z.enum(['kms', 'env']).optional(),
    RELAYER_PRIVATE_KEY: z
      .string()
      .regex(/^0x[0-9a-fA-F]{64}$/u, 'must be a 0x-prefixed 32-byte hex key')
      .optional(),
    /** KMS key id, ARN or alias (`alias/…`) of the relayer key (KeySpec ECC_SECG_P256K1). */
    RELAYER_KMS_KEY_ID: z.string().min(1).optional(),
    AWS_REGION: z
      .string()
      .regex(/^[a-z]{2}(-[a-z]+)+-\d$/u, 'must be an AWS region')
      .optional(),
    AWS_ACCESS_KEY_ID: z.string().min(16).optional(),
    AWS_SECRET_ACCESS_KEY: z.string().min(16).optional(),
    AWS_SESSION_TOKEN: z.string().min(1).optional(),
    /** Most wei the relayer commits per UTC day (fees paid + pending fee caps). */
    RELAYER_DAILY_BUDGET_WEI: wei.optional(),
    /** Warn "relayer balance low" under this; default = one day's budget. */
    RELAYER_MIN_BALANCE_WEI: wei.optional(),
    /** Unmined after this long → re-check, rebroadcast or fee-bump (PRD §13: 2 minutes). */
    RELAYER_TX_TIMEOUT_SECONDS: z.coerce.number().int().min(30).default(120),
    RELAYER_FEE_BUMP_PERCENT: z.coerce.number().int().min(10).max(200).default(20),
    RELAYER_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(10).default(3),
    RELAYER_MONITOR_SECONDS: z.coerce.number().int().min(5).default(30),
    /** Without a verified wallet, a player may publish achievements after N days (PRD §12). */
    ATTESTATION_MIN_ACCOUNT_AGE_DAYS: z.coerce.number().int().min(0).max(365).default(7),
    /** `achievements.attest` job interval: settle, queue and send attestations. */
    ATTESTATION_PROCESS_SECONDS: z.coerce.number().int().min(10).default(60),
    /** Sends of one attestation before it is `failed` (ops can re-queue it). */
    ATTESTATION_MAX_ATTEMPTS: z.coerce.number().int().min(1).max(20).default(5),
    /** Chain indexer (Backend PRD §13). Seconds between polls once caught up. */
    INDEXER_POLL_SECONDS: z.coerce.number().int().min(1).max(300).default(5),
    /** Most blocks per `getLogs` range (the PRD caps it at 2 000). */
    INDEXER_BLOCK_RANGE: z.coerce.number().int().min(1).max(2000).default(2000),
    /** Blocks to rewind when the last indexed block's hash changed (reorg). */
    INDEXER_REORG_DEPTH: z.coerce.number().int().min(1).max(1000).default(50),
    /** Warn when a stream is this many blocks behind the head (Backend PRD §14). */
    INDEXER_LAG_ALERT_BLOCKS: z.coerce.number().int().min(1).default(120),
    /**
     * First block for a stream with no cursor yet. Unset → the contract's deploy block from
     * `@wordplay/contracts` when the address matches it, else the current confirmed head.
     */
    INDEXER_START_BLOCK: z.coerce.number().int().min(0).optional(),
    /** Payments (General PRD §11.1, D-02). Unset treasury → payments answer CHAIN_UNAVAILABLE. */
    TREASURY_ADDRESS: Address.optional(),
    /**
     * `safe`: at boot the treasury must be a Safe (code + getThreshold/getOwners) with a
     * threshold of at least TREASURY_MIN_THRESHOLD, or the process stops (General PRD
     * §11.1, L14). Default `safe` when NODE_ENV=production, `off` otherwise (local chains
     * and tests pay an account). DEPLOY_ENV=production refuses `off`.
     */
    TREASURY_CHECK: z.enum(['safe', 'off']).optional(),
    TREASURY_MIN_THRESHOLD: z.coerce.number().int().min(1).max(20).default(2),
    PAYMENT_TOKENS_JSON: paymentTokens.default({}),
    /** Blocks a payment must be buried under before fulfilment (General PRD §11.1: 3). */
    PAYMENT_CONFIRMATIONS: z.coerce.number().int().min(1).max(64).default(3),
    /** How long a quoted order may be paid (General PRD §11.1: 15 minutes). */
    PAYMENT_ORDER_TTL_SECONDS: z.coerce.number().int().min(60).max(3600).default(900),
    /** A submitted hash with no receipt after this long goes to review (Backend PRD §10: 30 min). */
    PAYMENT_RECEIPT_TIMEOUT_SECONDS: z.coerce.number().int().min(60).default(1800),
    /** A transfer mined this long after the order's expiry is late → review. */
    PAYMENT_LATE_GRACE_SECONDS: z.coerce.number().int().min(0).default(60),
    /** Reconciliation cadence (Backend PRD §10: every 5 minutes). */
    PAYMENT_RECONCILE_SECONDS: z.coerce.number().int().min(10).default(300),
    /** Blocks one reconciliation run scans at most (RPC `getLogs` range limits). */
    PAYMENT_RECONCILE_MAX_BLOCKS: z.coerce.number().int().min(1).max(100_000).default(5000),
    /** Where the first scan starts, counted back from the head. */
    PAYMENT_RECONCILE_LOOKBACK_BLOCKS: z.coerce.number().int().min(0).default(20_000),
    /** A transfer matches an order mined up to this long after its expiry (PRD: 30 min). */
    PAYMENT_MATCH_WINDOW_SECONDS: z.coerce.number().int().min(0).default(1800),
    /** Orders a player may create per minute. */
    PURCHASES_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    /** Days a pass keeps its entitlements after its last period (General PRD §12: 3). */
    SUBSCRIPTION_GRACE_DAYS: z.coerce.number().int().min(0).max(30).default(3),
    /** Paid periods that may wait to start, the new one included (Backend PRD §11: 3). */
    SUBSCRIPTION_MAX_QUEUED_PERIODS: z.coerce.number().int().min(1).max(12).default(3),
    /** In-app renewal reminder this many days before the last pass ends (General PRD §12). */
    SUBSCRIPTION_REMINDER_DAYS: z.coerce.number().int().min(0).max(30).default(3),
    /** How often the pass lifecycle job runs (Backend PRD §11: hourly). */
    SUBSCRIPTION_LIFECYCLE_SWEEP_SECONDS: z.coerce.number().int().min(60).default(3600),
    /** MiniPay Add Cash deeplink shown when a balance is too low (docs.minipay.xyz). */
    MINIPAY_ADD_CASH_DEEPLINK: z.url({ protocol: /^https$/u }).optional(),
    /** Blocks a `prove` tx must be buried under before it counts (Backend PRD §6.2 "N"). */
    PROOF_CONFIRMATIONS: z.coerce.number().int().min(1).max(64).default(3),
    /** How long after challenge expiry a submitted proof may still confirm (PRD: 5 min). */
    PROOF_CONFIRM_GRACE_SECONDS: z.coerce.number().int().min(0).default(300),
    /** Wallet-proof challenge lifetime (Backend PRD §6.2: 10 minutes). */
    PROOF_CHALLENGE_TTL_SECONDS: z.coerce.number().int().min(60).default(600),
    /** `wp_device` cookie lifetime (Backend PRD §5.1: 400 days, the browser maximum). */
    DEVICE_COOKIE_MAX_AGE_DAYS: z.coerce.number().int().min(1).max(400).default(400),
    /** Auth attempts per minute (Backend PRD §6.1: 10 per IP, 5 per address). */
    AUTH_RATE_LIMIT_PER_IP: z.coerce.number().int().min(1).default(10),
    AUTH_RATE_LIMIT_PER_ADDRESS: z.coerce.number().int().min(1).default(5),
    /**
     * Current document versions players must accept (General PRD §6.2). Default: the
     * versions the clients ship; override only together with a client release.
     */
    TERMS_VERSION: z.string().min(1).max(64).default(LEGAL_DOCUMENT_VERSIONS.terms),
    PRIVACY_VERSION: z.string().min(1).max(64).default(LEGAL_DOCUMENT_VERSIONS.privacy),
    ANALYTICS_CONSENT_VERSION: z.string().min(1).max(64).default('draft-1'),
    /** UI/profile languages offered (LOOPHOLES L30), comma-separated primary subtags. */
    SUPPORTED_LANGUAGES: z
      .string()
      .default('en,fr,pt,sw')
      .transform((v) =>
        v
          .split(',')
          .map((s) => s.trim().toLowerCase())
          .filter(Boolean),
      )
      .pipe(z.array(z.string().regex(/^[a-z]{2,3}$/)).min(1)),
    PROFILE_UPDATES_PER_MINUTE: z.coerce.number().int().min(1).default(20),
    REPORTS_PER_HOUR: z.coerce.number().int().min(1).default(20),
    DAILY_TZ: timeZone.default('UTC'),
    GUESSES_PER_MINUTE: z.coerce.number().int().min(1).default(60),
    /** Players per private room (D-06 head-to-head: 2). */
    ROOM_CAPACITY: z.coerce.number().int().min(2).max(8).default(2),
    /** A room with no activity for this long expires (Implementation Plan M4-1: 30 min). */
    ROOM_IDLE_TTL_SECONDS: z.coerce.number().int().min(60).default(1800),
    /** How often the worker expires idle rooms. */
    ROOM_EXPIRY_SWEEP_SECONDS: z.coerce.number().int().min(5).default(60),
    /** Room joins per minute, per IP and per player (Backend PRD §14: 10/min). */
    ROOM_JOINS_PER_MINUTE: z.coerce.number().int().min(1).default(10),
    /** Wrong codes before joining is locked, and for how long (Backend PRD §14: 20, 15 min). */
    ROOM_JOIN_LOCKOUT_FAILURES: z.coerce.number().int().min(1).default(20),
    ROOM_JOIN_LOCKOUT_SECONDS: z.coerce.number().int().min(60).default(900),
    /** Socket client events allowed per player per window (all events; guesses get their own). */
    SOCKET_EVENTS_PER_WINDOW: z.coerce.number().int().min(1).default(30),
    SOCKET_RATE_WINDOW_SECONDS: z.coerce.number().int().min(1).default(10),
    /** An open socket re-checks its session at most this often (logout ends it). */
    SOCKET_REAUTH_SECONDS: z.coerce.number().int().min(5).default(60),
    /** A socket counts as present this long after its last heartbeat (every TTL / 3). */
    PRESENCE_TTL_SECONDS: z.coerce.number().int().min(3).default(30),
    /** Head-to-head rules (D-06): match length, start countdown, disconnect grace. */
    MATCH_DURATION_SECONDS: z.coerce.number().int().min(30).default(300),
    MATCH_COUNTDOWN_SECONDS: z.coerce.number().int().min(0).max(30).default(3),
    MATCH_DISCONNECT_GRACE_SECONDS: z.coerce.number().int().min(5).default(60),
    /** `match:guess` per player per window (Backend PRD §8: 5 per 2 s). */
    MATCH_GUESSES_PER_WINDOW: z.coerce.number().int().min(1).default(5),
    MATCH_GUESS_WINDOW_SECONDS: z.coerce.number().int().min(1).default(2),
    /** Backstop sweep for match timers that were lost (Redis down when armed). */
    MATCH_SWEEP_SECONDS: z.coerce.number().int().min(1).default(10),
    /** How often the worker unequips subscription cosmetics whose pass lapsed. */
    COSMETICS_UNEQUIP_SWEEP_SECONDS: z.coerce.number().int().min(60).default(3600),
    /** When the worker checks the gem ledger (cron, UTC; Backend PRD §4.4: nightly). */
    LEDGER_INVARIANT_CRON: z
      .string()
      .regex(/^\S+( \S+){4,5}$/u, 'must be a 5- or 6-field cron pattern')
      .default('30 3 * * *'),
    LOG_LEVEL: z
      .enum(['fatal', 'error', 'warn', 'info', 'debug', 'trace', 'silent'])
      .default('info'),
  })
  .superRefine((env, ctx) => {
    if (env.DEPLOY_ENV !== 'local' && env.NODE_ENV !== 'production') {
      ctx.addIssue({
        code: 'custom',
        path: ['NODE_ENV'],
        message: 'must be production when DEPLOY_ENV is staging or production',
      });
    }
    if (env.SESSION_TOUCH_SECONDS >= env.SESSION_TTL_SECONDS) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_TOUCH_SECONDS'],
        message: 'must be smaller than SESSION_TTL_SECONDS',
      });
    }
    if (env.WALLET_PROOF_ADDRESS !== undefined && env.CHAIN_RPC_URL === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['CHAIN_RPC_URL'],
        message: 'is required when WALLET_PROOF_ADDRESS is set',
      });
    }
    if (env.ACHIEVEMENT_REGISTRY_ADDRESS !== undefined && env.CHAIN_RPC_URL === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['CHAIN_RPC_URL'],
        message: 'is required when ACHIEVEMENT_REGISTRY_ADDRESS is set',
      });
    }
    if (env.RELAYER_SIGNER !== undefined) {
      const need = (key: keyof typeof env, why: string) => {
        if (env[key] === undefined) {
          ctx.addIssue({ code: 'custom', path: [key], message: `is required ${why}` });
        }
      };
      need('ACHIEVEMENT_REGISTRY_ADDRESS', 'when RELAYER_SIGNER is set');
      need('CHAIN_RPC_URL', 'when RELAYER_SIGNER is set');
      need('RELAYER_DAILY_BUDGET_WEI', 'when RELAYER_SIGNER is set');
      if (env.RELAYER_SIGNER === 'env') {
        need('RELAYER_PRIVATE_KEY', 'when RELAYER_SIGNER=env');
        // Backend PRD §13: an env key only in local development.
        if (env.DEPLOY_ENV !== 'local') {
          ctx.addIssue({
            code: 'custom',
            path: ['RELAYER_SIGNER'],
            message: 'env is for local development only; use kms',
          });
        }
      } else {
        for (const key of [
          'RELAYER_KMS_KEY_ID',
          'AWS_REGION',
          'AWS_ACCESS_KEY_ID',
          'AWS_SECRET_ACCESS_KEY',
        ] as const) {
          need(key, 'when RELAYER_SIGNER=kms');
        }
      }
    }
    if (env.RELAYER_PRIVATE_KEY !== undefined && env.RELAYER_SIGNER !== 'env') {
      ctx.addIssue({
        code: 'custom',
        path: ['RELAYER_PRIVATE_KEY'],
        message: 'is only read with RELAYER_SIGNER=env; remove it',
      });
    }
    if ((env.PROCESS_TYPE === 'indexer' || env.INDEXER_IN_API) && env.CHAIN_RPC_URL === undefined) {
      ctx.addIssue({
        code: 'custom',
        path: ['CHAIN_RPC_URL'],
        message: 'is required to run the indexer',
      });
    }
    if (env.TREASURY_ADDRESS !== undefined) {
      if (env.CHAIN_RPC_URL === undefined) {
        ctx.addIssue({
          code: 'custom',
          path: ['CHAIN_RPC_URL'],
          message: 'is required when TREASURY_ADDRESS is set',
        });
      }
      if ((env.PAYMENT_TOKENS_JSON[String(env.CHAIN_ID)] ?? []).length === 0) {
        ctx.addIssue({
          code: 'custom',
          path: ['PAYMENT_TOKENS_JSON'],
          message: 'needs at least one token for CHAIN_ID when TREASURY_ADDRESS is set',
        });
      }
    }
    if (env.DEPLOY_ENV === 'production' && env.TREASURY_CHECK === 'off') {
      ctx.addIssue({
        code: 'custom',
        path: ['TREASURY_CHECK'],
        message: 'cannot be off in production (the treasury must be a Safe)',
      });
    }
    if (env.DEPLOY_ENV === 'production' && env.TREASURY_MIN_THRESHOLD < 2) {
      ctx.addIssue({
        code: 'custom',
        path: ['TREASURY_MIN_THRESHOLD'],
        message: 'must be at least 2 in production',
      });
    }
    if (env.NODE_ENV !== 'production') return;
    const insecure = (value: string) => {
      const url = new URL(value);
      return url.protocol !== 'https:' || url.hostname === 'localhost';
    };
    if (insecure(env.PUBLIC_API_ORIGIN)) {
      ctx.addIssue({
        code: 'custom',
        path: ['PUBLIC_API_ORIGIN'],
        message: 'must be https (not localhost) in production',
      });
    }
    env.ALLOWED_ORIGINS.forEach((value, i) => {
      if (insecure(value)) {
        ctx.addIssue({
          code: 'custom',
          path: ['ALLOWED_ORIGINS', i],
          message: 'must be https (not localhost) in production',
        });
      }
    });
    const secrets = [env.SESSION_SECRET, env.DEVICE_CRED_PEPPER, env.PLAYER_REF_SECRET];
    if (new Set(secrets).size !== secrets.length) {
      ctx.addIssue({
        code: 'custom',
        path: ['SESSION_SECRET'],
        message: 'SESSION_SECRET, DEVICE_CRED_PEPPER and PLAYER_REF_SECRET must all differ',
      });
    }
  });

export type Config = z.output<typeof EnvSchema>;

/** Whether the boot treasury check runs (TREASURY_CHECK, defaulting by NODE_ENV). */
export function treasuryCheckEnabled(config: Config): boolean {
  return (config.TREASURY_CHECK ?? (config.NODE_ENV === 'production' ? 'safe' : 'off')) === 'safe';
}

export class ConfigError extends Error {
  override readonly name = 'ConfigError';
}

/**
 * Parse and validate the environment. Fails fast with variable names and reasons only;
 * values are never echoed (they may be secrets).
 */
export function loadConfig(env: Readonly<Record<string, string | undefined>>): Config {
  const result = EnvSchema.safeParse({
    ...env,
    APP_VERSION: env['APP_VERSION'] ?? env['RENDER_GIT_COMMIT'],
  });
  if (result.success) return result.data;
  const lines = result.error.issues.map((issue) => {
    const path = issue.path.map(String).join('.') || '(root)';
    const message =
      issue.code === 'invalid_type' ? 'is required or has the wrong type' : issue.message;
    return `  - ${path}: ${message}`;
  });
  throw new ConfigError(`Invalid backend configuration:\n${lines.join('\n')}`);
}
