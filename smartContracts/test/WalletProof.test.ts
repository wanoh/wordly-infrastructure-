import assert from 'node:assert/strict';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import { decodeEventLog, keccak256, parseEther, toHex, zeroHash } from 'viem';

/**
 * SC-009 from the client side: the way MiniPay sends `prove` and the way the backend reads
 * the receipt (decode `Proved` from the logs of this exact contract).
 */
describe('WalletProof (viem)', async () => {
  const { viem } = await network.create();
  const publicClient = await viem.getPublicClient();
  const [, player, other] = await viem.getWalletClients();
  if (player === undefined || other === undefined) throw new Error('need test accounts');

  it('prove emits Proved(sender, challenge), decodable from the receipt', async () => {
    const proof = await viem.deployContract('WalletProof');
    const challenge = keccak256(toHex('backend-issued challenge'));
    const hash = await proof.write.prove([challenge], { account: player.account });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.status, 'success');
    assert.equal(receipt.to?.toLowerCase(), proof.address.toLowerCase());

    const logs = receipt.logs.filter(
      (l) => l.address.toLowerCase() === proof.address.toLowerCase(),
    );
    assert.equal(logs.length, 1);
    const [log] = logs;
    if (log === undefined) throw new Error('no log');
    const decoded = decodeEventLog({ abi: proof.abi, data: log.data, topics: log.topics });
    assert.equal(decoded.eventName, 'Proved');
    assert.equal(decoded.args.account.toLowerCase(), player.account.address.toLowerCase());
    assert.equal(decoded.args.challenge, challenge);

    await viem.assertions.emitWithArgs(
      proof.write.prove([challenge], { account: other.account }),
      proof,
      'Proved',
      [other.account.address, challenge],
    );
  });

  it('rejects the zero challenge with ZeroChallenge', async () => {
    const proof = await viem.deployContract('WalletProof');
    await viem.assertions.revertWithCustomError(
      proof.write.prove([zeroHash], { account: player.account }),
      proof,
      'ZeroChallenge',
    );
  });

  it('rejects plain CELO transfers', async () => {
    const proof = await viem.deployContract('WalletProof');
    await assert.rejects(player.sendTransaction({ to: proof.address, value: parseEther('0.01') }));
    assert.equal(await publicClient.getBalance({ address: proof.address }), 0n);
  });

  it('has no state-changing surface beyond prove', async () => {
    const proof = await viem.deployContract('WalletProof');
    const functions = proof.abi.filter((item) => item.type === 'function').map((f) => f.name);
    assert.deepEqual(functions, ['prove']);
    const kinds = new Set<string>(proof.abi.map((item) => item.type));
    assert.ok(!kinds.has('receive') && !kinds.has('fallback'));
  });
});
