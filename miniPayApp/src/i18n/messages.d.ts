import type messages from '../../messages/en.json';
import type errors from '../../messages/en.errors.json';

// Type-checked message keys (next-intl AppConfig).
declare module 'next-intl' {
  interface AppConfig {
    Locale: 'en';
    Messages: typeof messages & { errors: typeof errors };
  }
}
