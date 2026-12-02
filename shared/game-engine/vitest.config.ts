import preset from '@wordplay/config/vitest';
import { defineConfig, mergeConfig } from 'vitest/config';

// Implementation plan M1-5 / Shared PRD §4: the engine requires 100% coverage.
export default mergeConfig(
  preset,
  defineConfig({
    test: {
      coverage: {
        thresholds: { lines: 100, branches: 100, functions: 100, statements: 100 },
      },
    },
  }),
);
