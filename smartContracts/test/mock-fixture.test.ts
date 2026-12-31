import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { describe, it } from 'node:test';
import hre, { network } from 'hardhat';
import { parseAbi } from 'viem';

/**
 * The backend's payment tests deploy MockERC20 on a local Hardhat node from a committed copy
 * of its ABI and bytecode (backend/test/fixtures/mock-erc20.json). This keeps that copy in
 * step with the source, and checks the mock behaves like the ERC-20 the verifier reads.
 */
const load = (name: string) =>
  JSON.parse(
    readFileSync(new URL(`../../backend/test/fixtures/${name}`, import.meta.url), 'utf8'),
  ) as { abi: unknown; bytecode: string };
const fixture = load('mock-erc20.json');
const safeFixture = load('mock-safe.json');

describe('MockERC20 fixture', async () => {
  const { viem } = await network.create();

  it('matches the compiled artifact', async () => {
    const artifact = await hre.artifacts.readArtifact('MockERC20');
    assert.deepEqual(fixture.abi, artifact.abi);
    assert.equal(fixture.bytecode, artifact.bytecode);
  });

  it('reports symbol and decimals and moves balances', async () => {
    const [, payer, treasury] = await viem.getWalletClients();
    assert.ok(payer && treasury);
    const client = await viem.getPublicClient();
    // Hardhat generates no contract types for test sources: go through viem with the ABI.
    const abi = parseAbi([
      'function symbol() view returns (string)',
      'function decimals() view returns (uint8)',
      'function balanceOf(address) view returns (uint256)',
      'function mint(address to, uint256 value)',
      'function transfer(address to, uint256 value) returns (bool)',
    ]);
    const { address } = await viem.deployContract('MockERC20', ['USDC', 6]);
    const read = { address, abi } as const;
    assert.equal(await client.readContract({ ...read, functionName: 'symbol' }), 'USDC');
    assert.equal(await client.readContract({ ...read, functionName: 'decimals' }), 6);
    const send = async (hash: `0x${string}`) => client.waitForTransactionReceipt({ hash });
    await send(
      await payer.writeContract({
        ...read,
        functionName: 'mint',
        args: [payer.account.address, 1_000_000n],
      }),
    );
    await send(
      await payer.writeContract({
        ...read,
        functionName: 'transfer',
        args: [treasury.account.address, 990_000n],
      }),
    );
    const held = await client.readContract({
      ...read,
      functionName: 'balanceOf',
      args: [treasury.account.address],
    });
    assert.equal(held, 990_000n);
  });
});

/** Same for MockSafe (backend/test/fixtures/mock-safe.json), the treasury check's Safe. */
describe('MockSafe fixture', async () => {
  const { viem } = await network.create();

  it('matches the compiled artifact', async () => {
    const artifact = await hre.artifacts.readArtifact('MockSafe');
    assert.deepEqual(safeFixture.abi, artifact.abi);
    assert.equal(safeFixture.bytecode, artifact.bytecode);
  });

  it('reports version, threshold and owners like a Safe', async () => {
    const [a, b, c] = await viem.getWalletClients();
    assert.ok(a && b && c);
    const owners = [a.account.address, b.account.address, c.account.address];
    const client = await viem.getPublicClient();
    const abi = parseAbi([
      'function VERSION() view returns (string)',
      'function getThreshold() view returns (uint256)',
      'function getOwners() view returns (address[])',
    ]);
    const { address } = await viem.deployContract('MockSafe', [owners, 2n]);
    const read = { address, abi } as const;
    assert.equal(await client.readContract({ ...read, functionName: 'VERSION' }), '1.4.1');
    assert.equal(await client.readContract({ ...read, functionName: 'getThreshold' }), 2n);
    const listed = await client.readContract({ ...read, functionName: 'getOwners' });
    assert.deepEqual(
      listed.map((o) => o.toLowerCase()),
      owners.map((o) => o.toLowerCase()),
    );
  });
});

/** The real AchievementRegistry, deployed by the backend relayer tests (M7-3). */
describe('AchievementRegistry fixture', () => {
  it('matches the compiled artifact', async () => {
    const registryFixture = load('achievement-registry.json');
    const artifact = await hre.artifacts.readArtifact('AchievementRegistry');
    assert.deepEqual(registryFixture.abi, artifact.abi);
    assert.equal(registryFixture.bytecode, artifact.bytecode);
  });
});
