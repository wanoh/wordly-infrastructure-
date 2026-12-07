import type messages from '../../messages/en.json';

// Type-checked message keys (next-intl AppConfig).
declare module 'next-intl' {
  interface AppConfig {
    Locale: 'en';
    Messages: typeof messages;
  }
}
