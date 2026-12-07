import { createConfig } from '@wordplay/config/eslint';

export default createConfig({ tsconfigRootDir: import.meta.dirname, browser: true });
