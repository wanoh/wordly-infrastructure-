import { defineConfig } from 'vitest/config';

// Integration tests need a container runtime (Docker or compatible) for Testcontainers.
export default defineConfig({
  test: {
    include: ['test/integration/**/*.test.ts'],
    environment: 'node',
    globalSetup: ['test/integration/global-setup.ts'],
    hookTimeout: 120_000,
    testTimeout: 30_000,
  },
});
