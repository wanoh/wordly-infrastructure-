import { z } from 'zod';

const origin = z.url().refine((value) => new URL(value).origin === value, {
  error: 'must be a bare origin like https://api.example.com (no path or trailing slash)',
});
const httpsUrl = z.url({ protocol: /^https$/u });
const hostUrl = (hosts: readonly string[]) =>
  httpsUrl.refine((value) => hosts.includes(new URL(value).hostname), {
    error: `must be an https link on ${hosts.join(' or ')}`,
  });

/**
 * Public, build-time configuration (CLAUDE.md rule 7: nothing commercial or environment-
 * specific is hardcoded). Everything here ends up in the shipped HTML/JS, so it must never
 * hold a secret. Validated when pages prerender, so a bad value fails the build.
 */
export const PublicEnvSchema = z
  .object({
    NEXT_PUBLIC_DEPLOY_ENV: z.enum(['local', 'staging', 'production']).default('local'),
    /** Backend origin (CORS + cookies); also the CSP `connect-src`. */
    NEXT_PUBLIC_API_ORIGIN: origin,
    /** 42220 Celo mainnet or 11142220 Celo Sepolia (CLAUDE.md rule 10). */
    NEXT_PUBLIC_CHAIN_ID: z.enum(['42220', '11142220']).transform(Number),
    /** WebApp, offered on /unsupported to visitors outside MiniPay. */
    NEXT_PUBLIC_WEBAPP_URL: httpsUrl,
    /** Where to get MiniPay (store / landing page), offered on /unsupported. */
    NEXT_PUBLIC_MINIPAY_DOWNLOAD_URL: httpsUrl,
    /** The operating entity shown in the footer (MiniPay PRD §1.12: "not MiniPay"). */
    NEXT_PUBLIC_OPERATOR_NAME: z.string().trim().min(1).max(80),
    /** Support contacts on /support (MiniPay PRD §4, listing §13). At least one in production. */
    NEXT_PUBLIC_SUPPORT_EMAIL: z.email().max(120).optional(),
    NEXT_PUBLIC_SUPPORT_TELEGRAM_URL: hostUrl(['t.me']).optional(),
    NEXT_PUBLIC_SUPPORT_WHATSAPP_URL: hostUrl([
      'wa.me',
      'api.whatsapp.com',
      'chat.whatsapp.com',
    ]).optional(),
    /**
     * Accept injected wallets other than MiniPay (desktop testing with a browser wallet).
     * Never in production: the app targets MiniPay only (MINI-001).
     */
    NEXT_PUBLIC_ALLOW_INJECTED_WALLETS: z.enum(['true', 'false']).default('false'),
    /**
     * Optional wrapper for room invite links, e.g. a MiniPay deeplink that opens the app;
     * `{url}` is replaced by the encoded `https://<app>/join/<token>`. Unset: the plain link.
     */
    NEXT_PUBLIC_INVITE_URL_TEMPLATE: httpsUrl
      .refine((value) => value.includes('{url}'), { error: 'must contain {url}' })
      .optional(),
    /**
     * Optional feeCurrency hint for the WalletProof transaction (a stablecoin or its fee
     * adapter on NEXT_PUBLIC_CHAIN_ID). Unset: MiniPay picks the stablecoin the player holds.
     */
    NEXT_PUBLIC_PROOF_FEE_CURRENCY: z
      .string()
      .regex(/^0x[0-9a-fA-F]{40}$/u, 'must be an address')
      .optional(),
    /**
     * Block explorer link for a transaction on NEXT_PUBLIC_CHAIN_ID (payments, published
     * achievements); `{hash}` is replaced by the hash (e.g. https://celoscan.io/tx/{hash}).
     * Unset: payments show the hash only, achievements no link.
     */
    NEXT_PUBLIC_EXPLORER_TX_URL: httpsUrl
      .refine((value) => value.includes('{hash}'), { error: 'must contain {hash}' })
      .optional(),
  })
  .superRefine((env, ctx) => {
    if (env.NEXT_PUBLIC_DEPLOY_ENV === 'local') return;
    const url = new URL(env.NEXT_PUBLIC_API_ORIGIN);
    if (url.protocol !== 'https:' || url.hostname === 'localhost') {
      ctx.addIssue({
        code: 'custom',
        path: ['NEXT_PUBLIC_API_ORIGIN'],
        message: 'must be https (not localhost) outside local builds',
      });
    }
    if (
      env.NEXT_PUBLIC_DEPLOY_ENV === 'production' &&
      env.NEXT_PUBLIC_ALLOW_INJECTED_WALLETS === 'true'
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['NEXT_PUBLIC_ALLOW_INJECTED_WALLETS'],
        message: 'must be false in production (MiniPay only)',
      });
    }
    if (
      env.NEXT_PUBLIC_DEPLOY_ENV === 'production' &&
      env.NEXT_PUBLIC_SUPPORT_EMAIL === undefined &&
      env.NEXT_PUBLIC_SUPPORT_TELEGRAM_URL === undefined &&
      env.NEXT_PUBLIC_SUPPORT_WHATSAPP_URL === undefined
    ) {
      ctx.addIssue({
        code: 'custom',
        path: ['NEXT_PUBLIC_SUPPORT_EMAIL'],
        message: 'production needs at least one support contact (email, Telegram or WhatsApp)',
      });
    }
    if (env.NEXT_PUBLIC_DEPLOY_ENV === 'production' && env.NEXT_PUBLIC_CHAIN_ID !== 42220) {
      ctx.addIssue({
        code: 'custom',
        path: ['NEXT_PUBLIC_CHAIN_ID'],
        message: 'production must use Celo mainnet (42220)',
      });
    }
  });

export type PublicEnv = z.output<typeof PublicEnvSchema>;

export function parsePublicEnv(env: Readonly<Record<string, string | undefined>>): PublicEnv {
  const result = PublicEnvSchema.safeParse(env);
  if (result.success) return result.data;
  const lines = result.error.issues.map(
    (issue) => `  - ${issue.path.map(String).join('.') || '(root)'}: ${issue.message}`,
  );
  throw new Error(`Invalid miniPayApp configuration:\n${lines.join('\n')}`);
}

/** An empty optional variable (`NAME=` in an env file) counts as not set. */
const unsetIfBlank = (value: string | undefined) => (value === '' ? undefined : value);

let cached: PublicEnv | undefined;

/**
 * Server components only (pages are prerendered at build time). Client code reads the
 * few values it needs through explicit `process.env.NEXT_PUBLIC_*` references instead, so
 * zod stays out of the browser bundle.
 */
export function publicEnv(): PublicEnv {
  cached ??= parsePublicEnv({
    NEXT_PUBLIC_DEPLOY_ENV: process.env.NEXT_PUBLIC_DEPLOY_ENV,
    NEXT_PUBLIC_API_ORIGIN: process.env.NEXT_PUBLIC_API_ORIGIN,
    NEXT_PUBLIC_CHAIN_ID: process.env.NEXT_PUBLIC_CHAIN_ID,
    NEXT_PUBLIC_WEBAPP_URL: process.env.NEXT_PUBLIC_WEBAPP_URL,
    NEXT_PUBLIC_MINIPAY_DOWNLOAD_URL: process.env.NEXT_PUBLIC_MINIPAY_DOWNLOAD_URL,
    NEXT_PUBLIC_OPERATOR_NAME: process.env.NEXT_PUBLIC_OPERATOR_NAME,
    NEXT_PUBLIC_SUPPORT_EMAIL: unsetIfBlank(process.env.NEXT_PUBLIC_SUPPORT_EMAIL),
    NEXT_PUBLIC_SUPPORT_TELEGRAM_URL: unsetIfBlank(process.env.NEXT_PUBLIC_SUPPORT_TELEGRAM_URL),
    NEXT_PUBLIC_SUPPORT_WHATSAPP_URL: unsetIfBlank(process.env.NEXT_PUBLIC_SUPPORT_WHATSAPP_URL),
    NEXT_PUBLIC_ALLOW_INJECTED_WALLETS: process.env.NEXT_PUBLIC_ALLOW_INJECTED_WALLETS,
    NEXT_PUBLIC_PROOF_FEE_CURRENCY: process.env.NEXT_PUBLIC_PROOF_FEE_CURRENCY,
    NEXT_PUBLIC_INVITE_URL_TEMPLATE: unsetIfBlank(process.env.NEXT_PUBLIC_INVITE_URL_TEMPLATE),
    NEXT_PUBLIC_EXPLORER_TX_URL: unsetIfBlank(process.env.NEXT_PUBLIC_EXPLORER_TX_URL),
  });
  return cached;
}
