import { getRequestConfig } from 'next-intl/server';

/** MVP ships English only (MiniPay PRD §2); more locales follow SUPPORTED_LANGUAGES. */
export const DEFAULT_LOCALE = 'en';

export default getRequestConfig(async () => ({
  locale: DEFAULT_LOCALE,
  // `errors` lives in its own file so the client error boundaries can import just that.
  messages: {
    ...(await import('../../messages/en.json')).default,
    errors: (await import('../../messages/en.errors.json')).default,
  },
}));
