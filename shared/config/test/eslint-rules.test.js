import { ESLint } from 'eslint';
import tseslint from 'typescript-eslint';
import { describe, expect, it } from 'vitest';
import { miniPayWalletSafety, noEthersImports } from '../eslint.js';

const lint = async (code, rules) => {
  const eslint = new ESLint({
    overrideConfigFile: true,
    overrideConfig: [{ files: ['**/*.ts'], languageOptions: { parser: tseslint.parser } }, rules],
  });
  const [result] = await eslint.lintText(code, { filePath: 'probe.ts' });
  return result.messages.map((m) => m.ruleId);
};

const baseRules = { rules: { 'no-restricted-imports': ['error', noEthersImports] } };

describe('base rules', () => {
  it.each([
    "import { Wallet } from 'ethers';",
    "import { id } from 'ethers/lib/utils';",
    "import { Contract } from '@ethersproject/contracts';",
  ])('bans ethers: %s', async (code) => {
    expect(await lint(code, baseRules)).toContain('no-restricted-imports');
  });

  it('allows viem', async () => {
    expect(await lint("import { parseUnits } from 'viem';", baseRules)).toEqual([]);
  });
});

describe('miniPay wallet-safety rules', () => {
  it.each([
    "import { useSignMessage } from 'wagmi';",
    "import { useSignTypedData } from 'wagmi';",
    "import { signMessage } from 'viem/actions';",
    "import { signTypedData } from 'wagmi/actions';",
    'await walletClient.signMessage({ message: "hi" });',
    'await client.signTypedData(data);',
    "await provider.request({ method: 'personal_sign', params: [] });",
    "await provider.request({ method: 'eth_signTypedData_v4', params: [] });",
    "import { Wallet } from 'ethers';",
    "import { RainbowKitProvider } from '@rainbow-me/rainbowkit';",
    "import { applyGuess } from '@wordplay/game-engine';",
  ])('rejects: %s', async (code) => {
    expect(await lint(code, miniPayWalletSafety)).not.toEqual([]);
  });

  it.each([
    "import { useAccount, useWriteContract } from 'wagmi';",
    "import { writeContract } from 'viem/actions';",
    'await walletClient.writeContract({ address, abi, functionName: "prove", args: [c] });',
    "import { formatShareText } from '@wordplay/game-engine/share';",
  ])('allows: %s', async (code) => {
    expect(await lint(code, miniPayWalletSafety)).toEqual([]);
  });
});
