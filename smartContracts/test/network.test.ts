import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';

// M1-7 placeholder: proves the node:test + viem runner works against the simulated chain.
describe('local network', () => {
  it('runs on chain 31337 with funded test accounts', async () => {
    const { viem } = await network.create();
    const client = await viem.getPublicClient();
    assert.equal(await client.getChainId(), 31337);
    const [wallet] = await viem.getWalletClients();
    assert.ok(wallet);
    assert.ok((await client.getBalance({ address: wallet.account.address })) > 0n);
  });
});
