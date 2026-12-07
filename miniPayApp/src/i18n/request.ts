import { getRequestConfig } from 'next-intl/server';

/** MVP ships English only (MiniPay PRD §2); more locales follow SUPPORTED_LANGUAGES. */
export const DEFAULT_LOCALE = 'en';

export default getRequestConfig(async () => ({
  locale: DEFAULT_LOCALE,
  messages: (await import('../../messages/en.json')).default,
}));
