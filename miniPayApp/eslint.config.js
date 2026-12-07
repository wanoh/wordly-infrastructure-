import { createMiniPayConfig } from '@wordplay/config/eslint';
import globals from 'globals';

export default [
  { ignores: ['out/**', 'next-env.d.ts'] },
  ...createMiniPayConfig({ tsconfigRootDir: import.meta.dirname }),
  {
    // Build/preview scripts run in Node, not the browser.
    files: ['scripts/**', 'test/**', '*.config.ts'],
    languageOptions: { globals: { ...globals.node } },
    rules: { 'no-console': 'off' },
  },
];
