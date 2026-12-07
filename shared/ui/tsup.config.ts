import { defineConfig } from 'tsup';

export default defineConfig({
  // One output file per source file (no bundling) so each module keeps its own
  // 'use client' directive for React Server Components.
  entry: ['src/**/*.ts', 'src/**/*.tsx'],
  bundle: false,
  format: ['esm'],
  target: 'es2023',
  // tsup injects `baseUrl` into the dts build, which TS 6 flags as deprecated.
  dts: { entry: 'src/index.ts', compilerOptions: { ignoreDeprecations: '6.0' } },
  sourcemap: false,
  clean: true,
});
