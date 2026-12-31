import { describe, expect, it } from 'vitest';
import { ConfigError, loadConfig, treasuryCheckEnabled } from '../src/config/env.ts';
import { testEnv } from './helpers/env.ts';

const prod = {
  NODE_ENV: 'production',
  PUBLIC_API_ORIGIN: 'https://api.wordplay.example',
  ALLOWED_ORIGINS: 'https://mini.wordplay.example',
};

describe('loadConfig', () => {
  it('parses a valid environment with typed values and defaults', () => {
    const config = loadConfig(testEnv({ DAILY_TZ: undefined }));
    expect(config.PORT).toBe(4000);
    expect(config.CHAIN_ID).toBe(11142220);
    expect(config.ALLOWED_ORIGINS).toEqual(['http://localhost:3000', 'http://localhost:3001']);
    expect(config.DAILY_TZ).toBe('UTC');
  });

  it('APP_VERSION falls back to RENDER_GIT_COMMIT, then "dev"', () => {
    expect(loadConfig(testEnv()).APP_VERSION).toBe('dev');
    expect(loadConfig(testEnv({ RENDER_GIT_COMMIT: 'deadbeef' })).APP_VERSION).toBe('deadbeef');
    expect(
      loadConfig(testEnv({ RENDER_GIT_COMMIT: 'deadbeef', APP_VERSION: 'v1' })).APP_VERSION,
    ).toBe('v1');
  });

  it('DEPLOY_ENV staging/production requires NODE_ENV=production', () => {
    expect(() => loadConfig(testEnv({ DEPLOY_ENV: 'staging' }))).toThrow(
      /NODE_ENV: must be production/,
    );
    expect(loadConfig(testEnv()).DEPLOY_ENV).toBe('local');
  });

  it('accepts a Neon-style connection string with TLS parameters', () => {
    const url = 'postgresql://u:p@ep-x-pooler.eu-central-1.aws.neon.tech/db?sslmode=require';
    expect(loadConfig(testEnv({ DATABASE_URL: url })).DATABASE_URL).toBe(url);
  });

  it('reports every missing variable by name', () => {
    const run = () => loadConfig({});
    expect(run).toThrow(ConfigError);
    expect(run).toThrow(/DATABASE_URL: is required/);
    expect(run).toThrow(/SESSION_SECRET: is required/);
  });

  it('never echoes values in the error (they may be secrets)', () => {
    const leaked = 'hunter2-not-long-enough';
    try {
      loadConfig(testEnv({ SESSION_SECRET: leaked }));
      expect.unreachable();
    } catch (err) {
      expect(String(err)).toMatch(/SESSION_SECRET: must be at least 32 characters/);
      expect(String(err)).not.toContain(leaked);
    }
  });

  it.each([
    ['CHAIN_ID', '44787'], // Alfajores is retired
    ['CHAIN_ID', '1'],
    ['DATABASE_URL', 'mysql://localhost/x'],
    ['REDIS_URL', 'http://localhost:6379'],
    ['ALLOWED_ORIGINS', 'http://localhost:3000/path'],
    ['ALLOWED_ORIGINS', ' , '],
    ['PUBLIC_API_ORIGIN', 'http://localhost:4000/'],
    ['DAILY_TZ', 'Mars/Olympus'],
    ['PORT', '70000'],
    ['PROCESS_TYPE', 'cron'],
    ['WORKER_IN_API', 'yes'],
    ['ROOM_CAPACITY', '1'],
    ['ROOM_CAPACITY', '9'],
    ['ROOM_IDLE_TTL_SECONDS', '10'],
    ['MATCH_DURATION_SECONDS', '10'],
    ['MATCH_COUNTDOWN_SECONDS', '60'],
  ])('rejects %s=%j', (key, value) => {
    expect(() => loadConfig(testEnv({ [key]: value }))).toThrow(new RegExp(key));
  });

  it('defaults rooms and matches to the PRD values and the worker to its own process', () => {
    const config = loadConfig(testEnv());
    expect(config).toMatchObject({
      WORKER_IN_API: false,
      ROOM_CAPACITY: 2,
      ROOM_IDLE_TTL_SECONDS: 1800,
      ROOM_EXPIRY_SWEEP_SECONDS: 60,
      ROOM_JOINS_PER_MINUTE: 10,
      ROOM_JOIN_LOCKOUT_FAILURES: 20,
      ROOM_JOIN_LOCKOUT_SECONDS: 900,
      SOCKET_EVENTS_PER_WINDOW: 30,
      SOCKET_RATE_WINDOW_SECONDS: 10,
      SOCKET_REAUTH_SECONDS: 60,
      PRESENCE_TTL_SECONDS: 30,
      MATCH_DURATION_SECONDS: 300,
      MATCH_COUNTDOWN_SECONDS: 3,
      MATCH_DISCONNECT_GRACE_SECONDS: 60,
      MATCH_GUESSES_PER_WINDOW: 5,
      MATCH_GUESS_WINDOW_SECONDS: 2,
      MATCH_SWEEP_SECONDS: 10,
    });
    expect(loadConfig(testEnv({ WORKER_IN_API: 'true' })).WORKER_IN_API).toBe(true);
  });

  it('indexer defaults follow Backend PRD §13 and it needs an RPC URL to run', () => {
    const config = loadConfig(testEnv());
    expect(config.INDEXER_IN_API).toBe(false);
    expect(config.INDEXER_POLL_SECONDS).toBe(5);
    expect(config.INDEXER_BLOCK_RANGE).toBe(2000);
    expect(config.INDEXER_REORG_DEPTH).toBe(50);
    expect(config.INDEXER_LAG_ALERT_BLOCKS).toBe(120);
    expect(config.INDEXER_START_BLOCK).toBeUndefined();
    expect(() => loadConfig(testEnv({ INDEXER_BLOCK_RANGE: '2001' }))).toThrow(ConfigError);
    expect(() => loadConfig(testEnv({ PROCESS_TYPE: 'indexer' }))).toThrow(
      /CHAIN_RPC_URL: is required to run the indexer/,
    );
    expect(() => loadConfig(testEnv({ INDEXER_IN_API: 'true' }))).toThrow(
      /CHAIN_RPC_URL: is required to run the indexer/,
    );
    expect(() =>
      loadConfig(testEnv({ ACHIEVEMENT_REGISTRY_ADDRESS: `0x${'1'.repeat(40)}` })),
    ).toThrow(/CHAIN_RPC_URL: is required when ACHIEVEMENT_REGISTRY_ADDRESS is set/);
    expect(
      loadConfig(testEnv({ PROCESS_TYPE: 'indexer', CHAIN_RPC_URL: 'https://rpc.example' }))
        .PROCESS_TYPE,
    ).toBe('indexer');
  });

  describe('relayer (M7-3)', () => {
    const base = {
      ACHIEVEMENT_REGISTRY_ADDRESS: `0x${'1'.repeat(40)}`,
      CHAIN_RPC_URL: 'https://rpc.example',
      RELAYER_DAILY_BUDGET_WEI: '500000000000000000',
    };
    const key = `0x${'ab'.repeat(32)}`;
    const kms = {
      RELAYER_SIGNER: 'kms',
      RELAYER_KMS_KEY_ID: 'alias/wordplay-relayer',
      AWS_REGION: 'eu-central-1',
      AWS_ACCESS_KEY_ID: 'AKIAEXAMPLEEXAMPLE',
      AWS_SECRET_ACCESS_KEY: 'secretsecretsecretsecret',
    };

    it('is off by default and parses amounts as bigint', () => {
      expect(loadConfig(testEnv()).RELAYER_SIGNER).toBeUndefined();
      const config = loadConfig(testEnv({ ...base, ...kms }));
      expect(config.RELAYER_DAILY_BUDGET_WEI).toBe(500_000_000_000_000_000n);
      expect(config.RELAYER_TX_TIMEOUT_SECONDS).toBe(120);
      expect(config.RELAYER_FEE_BUMP_PERCENT).toBe(20);
      expect(config.RELAYER_MAX_ATTEMPTS).toBe(3);
      expect(() =>
        loadConfig(testEnv({ ...base, ...kms, RELAYER_DAILY_BUDGET_WEI: '1.5' })),
      ).toThrow(/RELAYER_DAILY_BUDGET_WEI: must be a whole number of wei/);
    });

    it('needs the registry, an RPC URL, a budget and the KMS settings', () => {
      expect(() => loadConfig(testEnv({ RELAYER_SIGNER: 'kms' }))).toThrow(
        /ACHIEVEMENT_REGISTRY_ADDRESS: is required when RELAYER_SIGNER is set[\s\S]*RELAYER_DAILY_BUDGET_WEI[\s\S]*RELAYER_KMS_KEY_ID: is required when RELAYER_SIGNER=kms/,
      );
    });

    it('allows the env key in local development only, and never echoes it', () => {
      const local = loadConfig(
        testEnv({ ...base, RELAYER_SIGNER: 'env', RELAYER_PRIVATE_KEY: key }),
      );
      expect(local.RELAYER_SIGNER).toBe('env');
      let message = '';
      try {
        loadConfig(
          testEnv({
            ...base,
            ...prod,
            DEPLOY_ENV: 'staging',
            SESSION_SECRET: 'a'.repeat(32),
            DEVICE_CRED_PEPPER: 'b'.repeat(32),
            PLAYER_REF_SECRET: 'c'.repeat(32),
            RELAYER_SIGNER: 'env',
            RELAYER_PRIVATE_KEY: key,
          }),
        );
      } catch (err) {
        message = String(err);
      }
      expect(message).toMatch(/RELAYER_SIGNER: env is for local development only; use kms/);
      expect(message).not.toContain(key.slice(2));
      expect(() => loadConfig(testEnv({ RELAYER_PRIVATE_KEY: key }))).toThrow(
        /RELAYER_PRIVATE_KEY: is only read with RELAYER_SIGNER=env/,
      );
    });
  });

  it('accepts a valid IANA time zone', () => {
    expect(loadConfig(testEnv({ DAILY_TZ: 'Africa/Lagos' })).DAILY_TZ).toBe('Africa/Lagos');
  });

  describe('production', () => {
    const secrets = {
      SESSION_SECRET: 'a'.repeat(32),
      DEVICE_CRED_PEPPER: 'b'.repeat(32),
      PLAYER_REF_SECRET: 'c'.repeat(32),
    };

    it('checks the treasury Safe by default; production refuses turning it off', () => {
      expect(treasuryCheckEnabled(loadConfig(testEnv()))).toBe(false);
      expect(treasuryCheckEnabled(loadConfig(testEnv({ TREASURY_CHECK: 'safe' })))).toBe(true);
      const staging = loadConfig(testEnv({ ...prod, ...secrets, DEPLOY_ENV: 'staging' }));
      expect(treasuryCheckEnabled(staging)).toBe(true);
      expect(staging.TREASURY_MIN_THRESHOLD).toBe(2);
      expect(
        treasuryCheckEnabled(
          loadConfig(
            testEnv({ ...prod, ...secrets, DEPLOY_ENV: 'staging', TREASURY_CHECK: 'off' }),
          ),
        ),
      ).toBe(false);
      expect(() =>
        loadConfig(
          testEnv({ ...prod, ...secrets, DEPLOY_ENV: 'production', TREASURY_CHECK: 'off' }),
        ),
      ).toThrow(/TREASURY_CHECK: cannot be off in production/u);
      expect(() =>
        loadConfig(
          testEnv({ ...prod, ...secrets, DEPLOY_ENV: 'production', TREASURY_MIN_THRESHOLD: '1' }),
        ),
      ).toThrow(/TREASURY_MIN_THRESHOLD: must be at least 2 in production/u);
    });

    it('accepts https origins and distinct secrets', () => {
      expect(loadConfig(testEnv({ ...prod, ...secrets })).NODE_ENV).toBe('production');
      expect(loadConfig(testEnv({ ...prod, ...secrets, DEPLOY_ENV: 'staging' })).DEPLOY_ENV).toBe(
        'staging',
      );
    });

    it('requires https, non-localhost origins', () => {
      const run = () =>
        loadConfig(
          testEnv({ ...secrets, NODE_ENV: 'production', ALLOWED_ORIGINS: 'https://localhost' }),
        );
      expect(run).toThrow(/PUBLIC_API_ORIGIN: must be https/);
      expect(run).toThrow(/ALLOWED_ORIGINS\.0: must be https/);
    });

    it('requires distinct secrets', () => {
      const same = 'x'.repeat(32);
      expect(() =>
        loadConfig(
          testEnv({
            ...prod,
            SESSION_SECRET: same,
            DEVICE_CRED_PEPPER: same,
            PLAYER_REF_SECRET: same,
          }),
        ),
      ).toThrow(/must all differ/);
    });
  });

  it('session timing defaults to 30 days sliding with 5-minute touch throttle', () => {
    const config = loadConfig(testEnv());
    expect(config.SESSION_TTL_SECONDS).toBe(2_592_000);
    expect(config.SESSION_TOUCH_SECONDS).toBe(300);
  });

  it('rejects a touch interval that is not smaller than the TTL', () => {
    expect(() =>
      loadConfig(testEnv({ SESSION_TTL_SECONDS: '600', SESSION_TOUCH_SECONDS: '600' })),
    ).toThrow(/SESSION_TOUCH_SECONDS: must be smaller than SESSION_TTL_SECONDS/);
  });

  describe('payments', () => {
    const tokens = JSON.stringify({
      '11142220': [
        { symbol: 'USDm', address: '0xdE9e4C3ce781b4bA68120d6261cbad65ce0aB00b', decimals: 18 },
        { symbol: 'USD₮', address: '0xd077A400968890Eacc75cdc901F0356c943e4fDb', decimals: 6 },
      ],
    });
    const treasury = '0x1111111111111111111111111111111111111111';

    it('parses PAYMENT_TOKENS_JSON per chain with lowercase addresses and defaults', () => {
      const config = loadConfig(testEnv({ PAYMENT_TOKENS_JSON: tokens }));
      expect(config.PAYMENT_TOKENS_JSON['11142220']?.map((t) => t.address)).toEqual([
        '0xde9e4c3ce781b4ba68120d6261cbad65ce0ab00b',
        '0xd077a400968890eacc75cdc901f0356c943e4fdb',
      ]);
      expect(config.PAYMENT_CONFIRMATIONS).toBe(3);
      expect(config.PAYMENT_ORDER_TTL_SECONDS).toBe(900);
      expect(loadConfig(testEnv()).PAYMENT_TOKENS_JSON).toEqual({});
    });

    it('rejects malformed token config', () => {
      expect(() => loadConfig(testEnv({ PAYMENT_TOKENS_JSON: '{' }))).toThrow(/must be JSON/);
      const bad = (value: unknown) =>
        loadConfig(testEnv({ PAYMENT_TOKENS_JSON: JSON.stringify(value) }));
      expect(() =>
        bad({
          '42220': [
            { symbol: 'X', address: '0x1111111111111111111111111111111111111111', decimals: 1 },
          ],
        }),
      ).toThrow(ConfigError);
      expect(() =>
        bad({
          celo: [
            { symbol: 'X', address: '0x1111111111111111111111111111111111111111', decimals: 6 },
          ],
        }),
      ).toThrow(ConfigError);
      const t = { symbol: 'X', address: '0x1111111111111111111111111111111111111111', decimals: 6 };
      expect(() => bad({ '42220': [t, t] })).toThrow(/duplicate token/);
    });

    it('a treasury needs an RPC URL and tokens on CHAIN_ID', () => {
      expect(() => loadConfig(testEnv({ TREASURY_ADDRESS: treasury }))).toThrow(
        /CHAIN_RPC_URL: is required when TREASURY_ADDRESS is set/,
      );
      expect(() =>
        loadConfig(testEnv({ TREASURY_ADDRESS: treasury, CHAIN_RPC_URL: 'https://rpc.example' })),
      ).toThrow(/PAYMENT_TOKENS_JSON: needs at least one token/);
      const config = loadConfig(
        testEnv({
          TREASURY_ADDRESS: treasury,
          CHAIN_RPC_URL: 'https://rpc.example',
          PAYMENT_TOKENS_JSON: tokens,
        }),
      );
      expect(config.TREASURY_ADDRESS).toBe(treasury);
    });
  });
});
