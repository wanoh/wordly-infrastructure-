import { createConfig } from '@wordplay/config/eslint';

export default [
  { ignores: ['types/**'] },
  ...createConfig({ tsconfigRootDir: import.meta.dirname }),
  {
    // node:test's describe/it return promises the runner itself tracks.
    files: ['test/**/*.ts'],
    rules: {
      '@typescript-eslint/no-floating-promises': [
        'error',
        {
          allowForKnownSafeCalls: [
            { from: 'package', package: 'node:test', name: ['describe', 'it', 'test'] },
          ],
        },
      ],
    },
  },
];
