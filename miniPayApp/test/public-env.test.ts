import { describe, expect, it } from 'vitest';
import { parsePublicEnv } from '../src/config/public-env';

const base = {
  NEXT_PUBLIC_API_ORIGIN: 'http://localhost:4000',
  NEXT_PUBLIC_CHAIN_ID: '11142220',
  NEXT_PUBLIC_WEBAPP_URL: 'https://web.example.com',
  NEXT_PUBLIC_MINIPAY_DOWNLOAD_URL: 'https://minipay.example.com',
  NEXT_PUBLIC_OPERATOR_NAME: 'Example Ltd',
};

describe('parsePublicEnv', () => {
  it('accepts a local configuration and defaults DEPLOY_ENV to local', () => {
    expect(parsePublicEnv(base)).toMatchObject({
      NEXT_PUBLIC_DEPLOY_ENV: 'local',
      NEXT_PUBLIC_CHAIN_ID: 11142220,
    });
  });

  it.each([
    [{ NEXT_PUBLIC_API_ORIGIN: 'http://localhost:4000/' }, 'NEXT_PUBLIC_API_ORIGIN'],
    [{ NEXT_PUBLIC_CHAIN_ID: '44787' }, 'NEXT_PUBLIC_CHAIN_ID'],
    [{ NEXT_PUBLIC_WEBAPP_URL: 'http://web.example.com' }, 'NEXT_PUBLIC_WEBAPP_URL'],
    [{ NEXT_PUBLIC_OPERATOR_NAME: ' ' }, 'NEXT_PUBLIC_OPERATOR_NAME'],
    [{ NEXT_PUBLIC_DEPLOY_ENV: 'staging' }, 'must be https'],
    [
      {
        NEXT_PUBLIC_DEPLOY_ENV: 'production',
        NEXT_PUBLIC_API_ORIGIN: 'https://api.example.com',
      },
      'must use Celo mainnet',
    ],
    [
      {
        NEXT_PUBLIC_DEPLOY_ENV: 'production',
        NEXT_PUBLIC_API_ORIGIN: 'https://api.example.com',
        NEXT_PUBLIC_CHAIN_ID: '42220',
        NEXT_PUBLIC_ALLOW_INJECTED_WALLETS: 'true',
      },
      'must be false in production',
    ],
    [{ NEXT_PUBLIC_PROOF_FEE_CURRENCY: '0x12' }, 'must be an address'],
  ])('rejects %o', (override, message) => {
    expect(() => parsePublicEnv({ ...base, ...override })).toThrow(message);
  });

  it('names missing variables without echoing values', () => {
    expect(() => parsePublicEnv({})).toThrow(/NEXT_PUBLIC_API_ORIGIN/);
  });
});
