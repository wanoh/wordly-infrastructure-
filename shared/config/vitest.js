/**
 * Base Vitest options shared by every workspace. Consume with:
 *   import { defineConfig, mergeConfig } from 'vitest/config';
 *   import preset from '@wordplay/config/vitest';
 *   export default mergeConfig(preset, defineConfig({ test: { ... } }));
 */
const preset = {
  test: {
    include: ['src/**/*.test.ts', 'test/**/*.test.{ts,js}'],
    exclude: ['**/node_modules/**', '**/dist/**', 'test/integration/**'],
    environment: 'node',
    restoreMocks: true,
    coverage: {
      provider: 'v8',
      reporter: ['text', 'lcov'],
      include: ['src/**/*.ts'],
      exclude: ['src/**/*.test.ts', 'src/**/index.ts'],
    },
  },
};

export default preset;
