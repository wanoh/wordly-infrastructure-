import js from '@eslint/js';
import globals from 'globals';
import tseslint from 'typescript-eslint';

/**
 * CLAUDE.md rule 3 / General PRD C10: viem only, ethers.js is banned in every workspace.
 */
export const noEthersImports = {
  paths: [
    { name: 'ethers', message: 'viem only: ethers.js is banned (CLAUDE.md rule 3).' },
    { name: 'web3', message: 'viem only: web3.js is banned (CLAUDE.md rule 3).' },
  ],
  patterns: [
    { group: ['ethers/*', '@ethersproject/*'], message: 'viem only: ethers.js is banned.' },
  ],
};

const signingMessage =
  'MiniPay forbids message signing for access/auth (CLAUDE.md rule 2, MiniPay PRD §1.3).';

/**
 * Wallet-safety rules for miniPayApp: no message signing of any kind.
 * Exported separately so it can be unit-tested and reused.
 */
export const miniPayWalletSafety = {
  rules: {
    'no-restricted-imports': [
      'error',
      {
        paths: [
          ...noEthersImports.paths,
          {
            name: 'wagmi',
            importNames: ['useSignMessage', 'useSignTypedData'],
            message: signingMessage,
          },
          {
            name: 'wagmi/actions',
            importNames: ['signMessage', 'signTypedData'],
            message: signingMessage,
          },
          {
            name: 'viem/actions',
            importNames: ['signMessage', 'signTypedData'],
            message: signingMessage,
          },
          {
            name: '@wagmi/core',
            importNames: ['signMessage', 'signTypedData'],
            message: signingMessage,
          },
          {
            // CLAUDE.md rule 1: clients never evaluate guesses. Only the share helper.
            name: '@wordplay/game-engine',
            message: 'Frontends import only @wordplay/game-engine/share (Shared PRD §1).',
          },
        ],
        patterns: [
          ...noEthersImports.patterns,
          {
            group: ['@rainbow-me/*', '@walletconnect/*', '@reown/*'],
            message: 'MiniPay PRD §2: injected connector only.',
          },
        ],
      },
    ],
    'no-restricted-syntax': [
      'error',
      {
        selector:
          'Identifier[name=/^(signMessage|signTypedData|useSignMessage|useSignTypedData)$/]',
        message: signingMessage,
      },
      {
        selector: 'Literal[value=/^(personal_sign|eth_sign|eth_signTypedData(_v[0-9])?)$/]',
        message: signingMessage,
      },
    ],
  },
};

const ignores = {
  ignores: [
    '**/dist/**',
    '**/coverage/**',
    '**/.next/**',
    '**/.turbo/**',
    '**/node_modules/**',
    '**/artifacts/**',
    '**/cache/**',
  ],
};

/**
 * Base flat config for a TypeScript workspace.
 * @param {{ tsconfigRootDir: string, browser?: boolean }} options
 */
export function createConfig({ tsconfigRootDir, browser = false }) {
  return [
    ignores,
    js.configs.recommended,
    ...tseslint.configs.strictTypeChecked,
    ...tseslint.configs.stylisticTypeChecked,
    {
      languageOptions: {
        globals: browser ? { ...globals.browser } : { ...globals.node },
        parserOptions: { projectService: true, tsconfigRootDir },
      },
      rules: {
        'no-restricted-imports': ['error', noEthersImports],
        '@typescript-eslint/consistent-type-imports': 'error',
        '@typescript-eslint/restrict-template-expressions': ['error', { allowNumber: true }],
        'no-console': 'error',
      },
    },
    {
      files: ['**/*.{js,mjs,cjs}'],
      ...tseslint.configs.disableTypeChecked,
      languageOptions: {
        ...tseslint.configs.disableTypeChecked.languageOptions,
        globals: { ...globals.node },
      },
    },
  ];
}

/**
 * Config for miniPayApp: base config + wallet-safety bans.
 * @param {{ tsconfigRootDir: string }} options
 */
export function createMiniPayConfig({ tsconfigRootDir }) {
  return [...createConfig({ tsconfigRootDir, browser: true }), miniPayWalletSafety];
}

/** Config for plain-JS packages (shared/config itself). */
export function createJsConfig() {
  return [
    ignores,
    js.configs.recommended,
    {
      languageOptions: { globals: { ...globals.node } },
      rules: { 'no-restricted-imports': ['error', noEthersImports] },
    },
  ];
}
