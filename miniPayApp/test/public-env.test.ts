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
    [{ NEXT_PUBLIC_SUPPORT_EMAIL: 'not-an-email' }, 'NEXT_PUBLIC_SUPPORT_EMAIL'],
    [{ NEXT_PUBLIC_SUPPORT_TELEGRAM_URL: 'https://evil.example/t.me' }, 'https link on t.me'],
    [{ NEXT_PUBLIC_SUPPORT_TELEGRAM_URL: 'http://t.me/wordplay' }, 'NEXT_PUBLIC_SUPPORT_TELEGRAM'],
    [{ NEXT_PUBLIC_SUPPORT_WHATSAPP_URL: 'https://t.me/x' }, 'https link on wa.me'],
    [
      {
        NEXT_PUBLIC_DEPLOY_ENV: 'production',
        NEXT_PUBLIC_API_ORIGIN: 'https://api.example.com',
        NEXT_PUBLIC_CHAIN_ID: '42220',
      },
      'at least one support contact',
    ],
  ])('rejects %o', (override, message) => {
    expect(() => parsePublicEnv({ ...base, ...override })).toThrow(message);
  });

  it('accepts support contacts; production with one contact is valid', () => {
    expect(
      parsePublicEnv({
        ...base,
        NEXT_PUBLIC_DEPLOY_ENV: 'production',
        NEXT_PUBLIC_API_ORIGIN: 'https://api.example.com',
        NEXT_PUBLIC_CHAIN_ID: '42220',
        NEXT_PUBLIC_SUPPORT_WHATSAPP_URL: 'https://wa.me/15550000000',
      }),
    ).toMatchObject({ NEXT_PUBLIC_SUPPORT_WHATSAPP_URL: 'https://wa.me/15550000000' });
    expect(
      parsePublicEnv({
        ...base,
        NEXT_PUBLIC_SUPPORT_EMAIL: 'help@example.com',
        NEXT_PUBLIC_SUPPORT_TELEGRAM_URL: 'https://t.me/example',
      }),
    ).toMatchObject({ NEXT_PUBLIC_SUPPORT_EMAIL: 'help@example.com' });
  });

  it('takes an optional invite template that must wrap {url}', () => {
    expect(
      parsePublicEnv({ ...base, NEXT_PUBLIC_INVITE_URL_TEMPLATE: 'https://link.example/?u={url}' }),
    ).toMatchObject({ NEXT_PUBLIC_INVITE_URL_TEMPLATE: 'https://link.example/?u={url}' });
    expect(() =>
      parsePublicEnv({ ...base, NEXT_PUBLIC_INVITE_URL_TEMPLATE: 'https://link.example/' }),
    ).toThrow(/NEXT_PUBLIC_INVITE_URL_TEMPLATE/);
    expect(
      parsePublicEnv({ ...base, NEXT_PUBLIC_EXPLORER_TX_URL: 'https://celoscan.io/tx/{hash}' }),
    ).toMatchObject({ NEXT_PUBLIC_EXPLORER_TX_URL: 'https://celoscan.io/tx/{hash}' });
    expect(() =>
      parsePublicEnv({ ...base, NEXT_PUBLIC_EXPLORER_TX_URL: 'https://celoscan.io/tx/' }),
    ).toThrow(/NEXT_PUBLIC_EXPLORER_TX_URL/);
    expect(() =>
      parsePublicEnv({ ...base, NEXT_PUBLIC_EXPLORER_TX_URL: 'http://celoscan.io/tx/{hash}' }),
    ).toThrow(/NEXT_PUBLIC_EXPLORER_TX_URL/);
  });

  it('names missing variables without echoing values', () => {
    expect(() => parsePublicEnv({})).toThrow(/NEXT_PUBLIC_API_ORIGIN/);
  });
});
