import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, it } from 'node:test';
import { network } from 'hardhat';
import { decodeEventLog, keccak256, toHex, zeroAddress, type Hex } from 'viem';
import AchievementRegistryModule from '../ignition/modules/AchievementRegistry.ts';

interface Vectors {
  domain: Hex;
  vectors: {
    description: string;
    playerRef: Hex;
    achievementId: Hex;
    periodKey: string;
    claimId: Hex;
  }[];
}
const vectors = JSON.parse(
  readFileSync(
    join(import.meta.dirname, '..', '..', 'shared', 'contracts', 'test-vectors', 'claimId.json'),
    'utf8',
  ),
) as Vectors;

const ACH = keccak256(toHex('first-win'));
const PLAYER = keccak256(toHex('player-ref'));

/**
 * SC-001…SC-004, SC-010 from the client side: deploy through the Ignition module (role
 * wiring), then use the contract the way the relayer and the indexer will (viem writes,
 * receipts, `decodeEventLog`). Also pins claimId parity with the shared vector file.
 */
describe('AchievementRegistry (viem)', async () => {
  const { viem, ignition } = await network.create();
  const publicClient = await viem.getPublicClient();
  const wallets = await viem.getWalletClients();
  const wallet = (i: number) => {
    const w = wallets[i];
    if (w === undefined) throw new Error('need test accounts');
    return w;
  };
  const [deployer, admin, curator, attester, revoker, opsSafe, hotKey, stranger] = [
    0, 1, 2, 3, 4, 5, 6, 7,
  ].map(wallet) as [
    ReturnType<typeof wallet>,
    ReturnType<typeof wallet>,
    ReturnType<typeof wallet>,
    ReturnType<typeof wallet>,
    ReturnType<typeof wallet>,
    ReturnType<typeof wallet>,
    ReturnType<typeof wallet>,
    ReturnType<typeof wallet>,
  ];

  async function deploy() {
    const { achievementRegistry } = await ignition.deploy(AchievementRegistryModule, {
      parameters: {
        AchievementRegistryModule: {
          admin: admin.account.address,
          curator: curator.account.address,
          attester: attester.account.address,
          revoker: revoker.account.address,
          pausers: [opsSafe.account.address, hotKey.account.address],
        },
      },
    });
    await achievementRegistry.write.defineAchievement([ACH, 'ipfs://first-win.json', true], {
      account: curator.account,
    });
    return achievementRegistry;
  }

  it('Ignition wires every role to its holder and none to the deployer', async () => {
    const reg = await deploy();
    const roles = {
      admin: await reg.read.DEFAULT_ADMIN_ROLE(),
      curator: await reg.read.CURATOR_ROLE(),
      attester: await reg.read.ATTESTER_ROLE(),
      revoker: await reg.read.REVOKER_ROLE(),
      pauser: await reg.read.PAUSER_ROLE(),
    };
    assert.equal(await reg.read.hasRole([roles.admin, admin.account.address]), true);
    assert.equal(await reg.read.hasRole([roles.curator, curator.account.address]), true);
    assert.equal(await reg.read.hasRole([roles.attester, attester.account.address]), true);
    assert.equal(await reg.read.hasRole([roles.revoker, revoker.account.address]), true);
    assert.equal(await reg.read.hasRole([roles.pauser, opsSafe.account.address]), true);
    assert.equal(await reg.read.hasRole([roles.pauser, hotKey.account.address]), true);
    for (const role of Object.values(roles)) {
      assert.equal(await reg.read.hasRole([role, deployer.account.address]), false);
    }
    assert.equal(await reg.read.defaultAdminDelay(), 2 * 24 * 60 * 60);
  });

  it('claimIdOf matches every shared test vector', async () => {
    const reg = await deploy();
    assert.equal(await reg.read.CLAIM_DOMAIN(), vectors.domain);
    for (const v of vectors.vectors) {
      const onChain = await reg.read.claimIdOf([v.playerRef, v.achievementId, BigInt(v.periodKey)]);
      assert.equal(onChain, v.claimId, v.description);
    }
  });

  it('attest emits AchievementAttested, decodable from the receipt (SC-003)', async () => {
    const reg = await deploy();
    const hash = await reg.write.attest([PLAYER, ACH, 202612n, zeroAddress], {
      account: attester.account,
    });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    const logs = receipt.logs.filter((l) => l.address.toLowerCase() === reg.address.toLowerCase());
    assert.equal(logs.length, 1);
    const [log] = logs;
    if (log === undefined) throw new Error('no log');
    const decoded = decodeEventLog({ abi: reg.abi, data: log.data, topics: log.topics });
    assert.equal(decoded.eventName, 'AchievementAttested');
    assert.equal(decoded.args.claimId, await reg.read.claimIdOf([PLAYER, ACH, 202612n]));
    assert.equal(decoded.args.playerRef, PLAYER);
    assert.equal(decoded.args.achievementId, ACH);
    assert.equal(decoded.args.periodKey, 202612n);
    assert.equal(decoded.args.subject, zeroAddress);
    assert.equal(await reg.read.isValid([decoded.args.claimId]), true);
  });

  it('attest twice reverts AlreadyAttested; batch skips and counts (SC-002)', async () => {
    const reg = await deploy();
    await reg.write.attest([PLAYER, ACH, 0n, zeroAddress], { account: attester.account });
    await viem.assertions.revertWithCustomError(
      reg.write.attest([PLAYER, ACH, 0n, zeroAddress], { account: attester.account }),
      reg,
      'AlreadyAttested',
    );
    const other = keccak256(toHex('player-ref-2'));
    const items = [PLAYER, other, other].map((playerRef) => ({
      playerRef,
      achievementId: ACH,
      periodKey: 0n,
      subject: zeroAddress,
    }));
    const { result } = await publicClient.simulateContract({
      address: reg.address,
      abi: reg.abi,
      functionName: 'attestBatch',
      args: [items],
      account: attester.account,
    });
    assert.equal(result, 1n);
    const hash = await reg.write.attestBatch([items], { account: attester.account });
    const receipt = await publicClient.waitForTransactionReceipt({ hash });
    assert.equal(receipt.logs.length, 1);
  });

  it('every privileged function rejects a stranger (SC-001)', async () => {
    const reg = await deploy();
    const as = { account: stranger.account };
    const calls = [
      () => reg.write.defineAchievement([ACH, 'x', true], as),
      () => reg.write.attest([PLAYER, ACH, 0n, zeroAddress], as),
      () =>
        reg.write.attestBatch(
          [[{ playerRef: PLAYER, achievementId: ACH, periodKey: 0n, subject: zeroAddress }]],
          as,
        ),
      () => reg.write.revoke([PLAYER, PLAYER], as),
      () => reg.write.pause(as),
      () => reg.write.unpause(as),
    ];
    for (const call of calls) {
      await viem.assertions.revertWithCustomError(call(), reg, 'AccessControlUnauthorizedAccount');
    }
  });

  it('pause blocks attest, revoke still works, only admin unpauses (SC-004)', async () => {
    const reg = await deploy();
    const claimHash = await reg.write.attest([PLAYER, ACH, 0n, zeroAddress], {
      account: attester.account,
    });
    await publicClient.waitForTransactionReceipt({ hash: claimHash });
    const claimId = await reg.read.claimIdOf([PLAYER, ACH, 0n]);
    await reg.write.pause({ account: hotKey.account });
    await viem.assertions.revertWithCustomError(
      reg.write.attest([keccak256(toHex('p2')), ACH, 0n, zeroAddress], {
        account: attester.account,
      }),
      reg,
      'EnforcedPause',
    );
    await viem.assertions.emitWithArgs(
      reg.write.revoke([claimId, toHex('fraud', { size: 32 })], { account: revoker.account }),
      reg,
      'AttestationRevoked',
      [claimId, toHex('fraud', { size: 32 })],
    );
    assert.equal(await reg.read.isValid([claimId]), false);
    await viem.assertions.revertWithCustomError(
      reg.write.unpause({ account: opsSafe.account }),
      reg,
      'AccessControlUnauthorizedAccount',
    );
    await reg.write.unpause({ account: admin.account });
    assert.equal(await reg.read.paused(), false);
  });
});
