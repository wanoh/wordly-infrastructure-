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
  {
    // `expect(api.session).toHaveBeenCalled()` reads mocked methods off their object.
    files: ['test/**'],
    rules: { '@typescript-eslint/unbound-method': 'off' },
  },
];
