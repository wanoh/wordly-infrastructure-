import { defineConfig } from 'tsup';

export default defineConfig({
  entry: ['src/index.ts', 'src/share.ts'],
  format: ['esm'],
  target: 'es2023',
  // tsup injects `baseUrl` into the dts build, which TS 6 flags as deprecated.
  dts: { compilerOptions: { ignoreDeprecations: '6.0' } },
  sourcemap: true,
  clean: true,
});
