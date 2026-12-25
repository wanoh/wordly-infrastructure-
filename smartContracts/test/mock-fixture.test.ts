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
const fixture = JSON.parse(
  readFileSync(new URL('../../backend/test/fixtures/mock-erc20.json', import.meta.url), 'utf8'),
) as { abi: unknown; bytecode: string };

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
