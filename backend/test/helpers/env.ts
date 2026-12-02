/** A complete, valid environment for tests. Override per case. */
export function testEnv(overrides: Record<string, string | undefined> = {}) {
  return {
    NODE_ENV: 'test',
    PROCESS_TYPE: 'api',
    PORT: '4000',
    PUBLIC_API_ORIGIN: 'http://localhost:4000',
    ALLOWED_ORIGINS: 'http://localhost:3000, http://localhost:3001',
    COOKIE_DOMAIN: 'localhost',
    DATABASE_URL: 'postgres://wordplay:wordplay@localhost:5432/wordplay',
    REDIS_URL: 'redis://localhost:6379',
    SESSION_SECRET: 's'.repeat(32),
    DEVICE_CRED_PEPPER: 'p'.repeat(32),
    PLAYER_REF_SECRET: 'r'.repeat(32),
    CHAIN_ID: '11142220',
    LOG_LEVEL: 'silent',
    ...overrides,
  };
}
