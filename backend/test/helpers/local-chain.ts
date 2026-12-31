import { spawn, type ChildProcess } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { createServer } from 'node:net';
import { fileURLToPath } from 'node:url';
import {
  createPublicClient,
  createTestClient,
  createWalletClient,
  defineChain,
  http,
  type Abi,
  type Address,
  type Hex,
} from 'viem';

/**
 * Local chain fixture for payment tests (Implementation Plan M5-5): a Hardhat node from the
 * smartContracts workspace, run with Celo Sepolia's chain id so the backend's chain config
 * applies unchanged, plus MockERC20 tokens deployed from a committed artifact
 * (`test/fixtures/mock-erc20.json`) and MockSafe (`test/fixtures/mock-safe.json`), both kept
 * in sync by smartContracts' mock-fixture test.
 * Hardhat's dev accounts are unlocked, so no private key appears here.
 */
const CHAIN_ID = 11142220;
const contractsDir = fileURLToPath(new URL('../../../smartContracts/', import.meta.url));
const mock = JSON.parse(
  readFileSync(new URL('../fixtures/mock-erc20.json', import.meta.url), 'utf8'),
) as { abi: Abi; bytecode: Hex };

const safeMock = JSON.parse(
  readFileSync(new URL('../fixtures/mock-safe.json', import.meta.url), 'utf8'),
) as { abi: Abi; bytecode: Hex };

const registryFixture = JSON.parse(
  readFileSync(new URL('../fixtures/achievement-registry.json', import.meta.url), 'utf8'),
) as { abi: Abi; bytecode: Hex };

const MOCK_ABI = [
  {
    type: 'function',
    name: 'mint',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
    ],
    outputs: [],
  },
  {
    type: 'function',
    name: 'transfer',
    stateMutability: 'nonpayable',
    inputs: [
      { name: 'to', type: 'address' },
      { name: 'value', type: 'uint256' },
    ],
    outputs: [{ type: 'bool' }],
  },
] as const;

export interface LocalChain {
  url: string;
  /** Hardhat's 20 funded dev accounts (lowercase). */
  accounts: Address[];
  deployToken(symbol: string, decimals: number): Promise<Address>;
  /** A MockSafe (`test/fixtures/mock-safe.json`) reporting these owners and threshold. */
  deploySafe(owners: readonly Address[], threshold: number): Promise<Address>;
  mint(token: Address, to: Address, value: bigint): Promise<void>;
  /** Sends `transfer(to, value)` from `from`; resolves with the mined tx hash. */
  transfer(token: Address, from: Address, to: Address, value: bigint): Promise<Hex>;
  /** Mines `blocks` empty blocks (for confirmations). */
  mine(blocks: number): Promise<void>;
  /**
   * The real AchievementRegistry (`test/fixtures/achievement-registry.json`): `attester`
   * holds ATTESTER_ROLE, the deployer every other role; `achievements` are defined active.
   */
  deployRegistry(attester: Address, achievements: readonly Hex[]): Promise<Address>;
  /** Pauses the registry (deployer is a pauser). */
  pauseRegistry(registry: Address): Promise<void>;
  /** `hardhat_setBalance`. */
  setBalance(address: Address, wei: bigint): Promise<void>;
  /** `evm_setAutomine`: off keeps sent transactions pending until `mine`. */
  setAutomine(enabled: boolean): Promise<void>;
  /** `hardhat_dropTransaction`: the node forgets a pending transaction. */
  dropTransaction(hash: Hex): Promise<void>;
  /** `evm_snapshot`: the id to revert to. */
  snapshot(): Promise<Hex>;
  /** `evm_revert`: drops every block after the snapshot (then mine to fork the chain). */
  revert(id: Hex): Promise<void>;
  stop(): Promise<void>;
}

async function freePort(): Promise<number> {
  return new Promise((resolve, reject) => {
    const server = createServer();
    server.once('error', reject);
    server.listen(0, '127.0.0.1', () => {
      const address = server.address();
      server.close(() => {
        if (address === null || typeof address === 'string') reject(new Error('no port'));
        else resolve(address.port);
      });
    });
  });
}

export async function startLocalChain(timeoutMs = 120_000): Promise<LocalChain> {
  const port = await freePort();
  const url = `http://127.0.0.1:${String(port)}`;
  const child: ChildProcess = spawn(
    'node_modules/.bin/hardhat',
    ['node', '--chain-id', String(CHAIN_ID), '--port', String(port)],
    {
      cwd: contractsDir,
      stdio: ['ignore', 'ignore', 'pipe'],
      env: { ...process.env, NO_COLOR: '1' },
    },
  );
  let stderr = '';
  child.stderr?.on('data', (chunk: Buffer) => {
    stderr = (stderr + chunk.toString()).slice(-2000);
  });

  const chain = defineChain({
    id: CHAIN_ID,
    name: 'local',
    nativeCurrency: { name: 'CELO', symbol: 'CELO', decimals: 18 },
    rpcUrls: { default: { http: [url] } },
  });
  const transport = http(url, { timeout: 30_000 });
  const pub = createPublicClient({ chain, transport, pollingInterval: 100 });
  const wallet = createWalletClient({ chain, transport });
  const test = createTestClient({ chain, transport, mode: 'hardhat' });

  const deadline = Date.now() + timeoutMs;
  for (;;) {
    if (child.exitCode !== null) throw new Error(`hardhat node exited: ${stderr}`);
    try {
      if ((await pub.getChainId()) === CHAIN_ID) break;
    } catch {
      // Not listening yet.
    }
    if (Date.now() > deadline) {
      child.kill('SIGKILL');
      throw new Error(`hardhat node did not start within ${String(timeoutMs)} ms: ${stderr}`);
    }
    await new Promise((r) => setTimeout(r, 250));
  }
  const accounts = (await wallet.getAddresses()).map((a) => a.toLowerCase() as Address);
  const deployer = accounts[0];
  if (deployer === undefined) throw new Error('hardhat node has no accounts');

  const mined = async (hash: Hex) => {
    await pub.waitForTransactionReceipt({ hash });
    return hash;
  };

  return {
    url,
    accounts,
    async deployToken(symbol, decimals) {
      const hash = await wallet.deployContract({
        account: deployer,
        abi: mock.abi,
        bytecode: mock.bytecode,
        args: [symbol, decimals],
      });
      const receipt = await pub.waitForTransactionReceipt({ hash });
      if (receipt.contractAddress == null) throw new Error('MockERC20 deploy failed');
      return receipt.contractAddress.toLowerCase() as Address;
    },
    async deploySafe(owners, threshold) {
      const hash = await wallet.deployContract({
        account: deployer,
        abi: safeMock.abi,
        bytecode: safeMock.bytecode,
        args: [owners, BigInt(threshold)],
      });
      const receipt = await pub.waitForTransactionReceipt({ hash });
      if (receipt.contractAddress == null) throw new Error('MockSafe deploy failed');
      return receipt.contractAddress.toLowerCase() as Address;
    },
    async mint(token, to, value) {
      await mined(
        await wallet.writeContract({
          account: deployer,
          address: token,
          abi: MOCK_ABI,
          functionName: 'mint',
          args: [to, value],
        }),
      );
    },
    async transfer(token, from, to, value) {
      return mined(
        await wallet.writeContract({
          account: from,
          address: token,
          abi: MOCK_ABI,
          functionName: 'transfer',
          args: [to, value],
        }),
      );
    },
    async mine(blocks) {
      await test.mine({ blocks });
    },
    async deployRegistry(attester, achievements) {
      const hash = await wallet.deployContract({
        account: deployer,
        abi: registryFixture.abi,
        bytecode: registryFixture.bytecode,
        args: [deployer, deployer, attester, deployer, [deployer]],
      });
      const receipt = await pub.waitForTransactionReceipt({ hash });
      if (receipt.contractAddress == null) throw new Error('AchievementRegistry deploy failed');
      const registry = receipt.contractAddress.toLowerCase() as Address;
      for (const id of achievements) {
        await mined(
          await wallet.writeContract({
            account: deployer,
            address: registry,
            abi: registryFixture.abi,
            functionName: 'defineAchievement',
            args: [id, 'ipfs://test.json', true],
          }),
        );
      }
      return registry;
    },
    async pauseRegistry(registry) {
      await mined(
        await wallet.writeContract({
          account: deployer,
          address: registry,
          abi: registryFixture.abi,
          functionName: 'pause',
        }),
      );
    },
    async setBalance(address, wei) {
      await test.setBalance({ address, value: wei });
    },
    async setAutomine(enabled) {
      await test.setAutomine(enabled);
    },
    async dropTransaction(hash) {
      await test.dropTransaction({ hash });
    },
    snapshot: () => test.snapshot(),
    async revert(id) {
      await test.revert({ id });
    },
    async stop() {
      if (child.exitCode !== null) return;
      const state = { exited: false };
      const exit = new Promise<void>((resolve) =>
        child.once('exit', () => {
          state.exited = true;
          resolve();
        }),
      );
      child.kill('SIGTERM');
      await Promise.race([exit, new Promise((r) => setTimeout(r, 5_000))]);
      if (!state.exited) child.kill('SIGKILL');
    },
  };
}
