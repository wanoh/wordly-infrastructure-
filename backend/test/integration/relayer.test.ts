import { achievementRegistryAbi, claimIdOf } from '@wordplay/contracts';
import { and, eq } from 'drizzle-orm';
import { pino } from 'pino';
import {
  createPublicClient,
  defineChain,
  http,
  keccak256,
  parseEther,
  parseGwei,
  toHex,
  zeroAddress,
  type Address,
  type Hex,
} from 'viem';
import { generatePrivateKey } from 'viem/accounts';
import { afterAll, beforeAll, describe, expect, inject, it } from 'vitest';
import { chainTransactions } from '../../src/db/schema/index.ts';
import { createDatabase } from '../../src/infra/db.ts';
import { AttestationSender } from '../../src/modules/blockchain/attestation-sender.ts';
import { envAccount } from '../../src/modules/blockchain/relayer-account.ts';
import { RelayerBudgetError, RelayerService } from '../../src/modules/blockchain/relayer.ts';
import { startLocalChain, type LocalChain } from '../helpers/local-chain.ts';

/**
 * M7-3: the relayer against a local Hardhat node running the real AchievementRegistry and
 * Postgres. Each test uses a fresh relayer key, so rows never mix in the shared database.
 */
const CHAIN_ID = 11142220;
const { pool, db } = createDatabase(inject('databaseUrl'));
const ACH = keccak256(toHex('first-win'));

interface Line {
  level: number;
  msg: string;
  [k: string]: unknown;
}

let local: LocalChain;
beforeAll(async () => {
  local = await startLocalChain();
}, 180_000);
afterAll(async () => {
  await local.stop();
  await pool.end();
});

async function setup(options: { budget?: bigint; minBalance?: bigint; balance?: bigint } = {}) {
  const account = envAccount(generatePrivateKey());
  await local.setBalance(account.address, options.balance ?? parseEther('10'));
  const registry = await local.deployRegistry(account.address, [ACH]);
  const chain = defineChain({
    id: CHAIN_ID,
    name: 'local',
    nativeCurrency: { name: 'CELO', symbol: 'CELO', decimals: 18 },
    rpcUrls: { default: { http: [local.url] } },
  });
  const client = createPublicClient({ chain, transport: http(local.url) });
  const lines: Line[] = [];
  const logger = pino(
    { level: 'info' },
    { write: (s: string) => lines.push(JSON.parse(s) as Line) },
  );
  const clock = { now: new Date() };
  const relayer = new RelayerService({
    db,
    client,
    account,
    chainId: CHAIN_ID,
    dailyBudgetWei: options.budget ?? parseEther('1'),
    minBalanceWei: options.minBalance ?? 0n,
    confirmations: 2,
    txTimeoutSeconds: 120,
    feeBumpPercent: 20,
    maxAttempts: 3,
    logger,
    now: () => clock.now,
  });
  const sender = new AttestationSender({ client, relayer, registry });
  const rows = () =>
    db
      .select()
      .from(chainTransactions)
      .where(
        and(
          eq(chainTransactions.chainId, CHAIN_ID),
          eq(chainTransactions.fromAddress, account.address.toLowerCase()),
        ),
      )
      .orderBy(chainTransactions.nonce, chainTransactions.attempts);
  const isValid = (claimId: Hex) =>
    client.readContract({
      address: registry,
      abi: achievementRegistryAbi,
      functionName: 'isValid',
      args: [claimId],
    });
  const later = (seconds: number) => {
    clock.now = new Date(clock.now.getTime() + seconds * 1000);
  };
  return { account, registry, client, relayer, sender, rows, isValid, lines, later };
}

const item = (n: number, periodKey = 0n) => ({
  playerRef: keccak256(toHex(`player-${String(n)}-${String(Math.random())}`)),
  achievementId: ACH,
  periodKey,
  subject: zeroAddress as Address,
});

describe('relayer (local Hardhat node)', () => {
  it('attests a batch, then records mined and confirmed with the fee paid', async () => {
    const { sender, relayer, rows, isValid } = await setup();
    const items = [item(1), item(2, 202612n)];
    const result = await sender.send(items);
    expect(result.alreadyOnChain).toEqual([]);
    expect(result.sent).toEqual(
      items.map((i) => claimIdOf(i.playerRef, i.achievementId, i.periodKey)),
    );
    expect(result.tx).toMatchObject({ nonce: 0, broadcast: true });
    for (const id of result.sent) expect(await isValid(id)).toBe(true);

    let [row] = await rows();
    expect(row).toMatchObject({ status: 'pending', purpose: 'attest_batch', attempts: 1 });
    expect((row?.payload as { claimIds: Hex[] }).claimIds).toEqual(result.sent);
    expect(await relayer.monitor()).toMatchObject({ mined: 1, confirmed: 0 });
    [row] = await rows();
    expect(row?.status).toBe('mined');
    expect(row?.feeWei).toBeGreaterThan(0n);
    expect(row?.feeWei ?? 0n).toBeLessThanOrEqual(row?.maxCostWei ?? 0n);
    await local.mine(2);
    expect(await relayer.monitor()).toMatchObject({ confirmed: 1 });
    expect((await rows())[0]?.status).toBe('confirmed');
  });

  it('never resends a claim already on-chain', async () => {
    const { sender, rows } = await setup();
    const first = [item(1), item(2)];
    await sender.send(first);
    const again = await sender.send(first);
    expect(again).toMatchObject({ sent: [], tx: null });
    expect(again.alreadyOnChain).toHaveLength(2);
    const fresh = item(3);
    const mixed = await sender.send([first[0] ?? fresh, fresh, fresh]);
    expect(mixed.sent).toEqual([claimIdOf(fresh.playerRef, fresh.achievementId, 0n)]);
    expect(mixed.alreadyOnChain).toHaveLength(1);
    expect((await rows()).map((r) => r.nonce)).toEqual([0, 1]);
  });

  it('hands out consecutive nonces to concurrent sends', async () => {
    const { sender, relayer, rows } = await setup();
    await Promise.all([1, 2, 3, 4].map((n) => sender.send([item(n)])));
    expect((await rows()).map((r) => r.nonce)).toEqual([0, 1, 2, 3]);
    expect(await relayer.monitor()).toMatchObject({ mined: 4, failed: 0 });
  });

  it('refuses a send past the daily budget and records nothing', async () => {
    const { sender, rows, lines } = await setup({ budget: 1n });
    await expect(sender.send([item(1)])).rejects.toBeInstanceOf(RelayerBudgetError);
    expect(await rows()).toEqual([]);
    expect(lines.some((l) => l.msg === 'relayer budget reached')).toBe(true);
  });

  it('records nothing when the call would revert (paused registry)', async () => {
    const { sender, registry, rows } = await setup();
    await local.pauseRegistry(registry);
    await expect(sender.send([item(1)])).rejects.toThrow();
    expect(await rows()).toEqual([]);
  });

  it('fee-bumps a stuck transaction; the losing broadcast becomes replaced', async () => {
    const { sender, relayer, rows, isValid, later } = await setup();
    await local.setAutomine(false);
    try {
      const { sent } = await sender.send([item(1)]);
      expect(await relayer.monitor()).toMatchObject({ mined: 0, bumped: 0 }); // not yet stale
      later(121);
      expect(await relayer.monitor()).toMatchObject({ bumped: 1 });
      const [first, second] = await rows();
      expect(second).toMatchObject({ nonce: first?.nonce, attempts: 2, status: 'pending' });
      expect(second?.maxFeePerGas ?? 0n).toBeGreaterThanOrEqual(
        ((first?.maxFeePerGas ?? 0n) * 120n) / 100n,
      );
      await local.mine(1);
      expect(await relayer.monitor()).toMatchObject({ mined: 1 });
      const after = await rows();
      expect(after.map((r) => r.status)).toEqual(['replaced', 'mined']);
      expect(await isValid(sent[0] ?? '0x')).toBe(true);
    } finally {
      await local.setAutomine(true);
    }
  });

  it('rebroadcasts a transaction the node dropped', async () => {
    const { sender, relayer, rows, later } = await setup();
    await local.setAutomine(false);
    try {
      const { tx } = await sender.send([item(1)]);
      await local.dropTransaction(tx?.txHash ?? '0x');
      later(121);
      expect(await relayer.monitor()).toMatchObject({ rebroadcast: 1, bumped: 0 });
      await local.mine(1);
      expect(await relayer.monitor()).toMatchObject({ mined: 1 });
      expect((await rows()).map((r) => r.status)).toEqual(['mined']);
    } finally {
      await local.setAutomine(true);
    }
  });

  it('flags a nonce taken by a transaction it never sent', async () => {
    const { sender, relayer, account, client, rows, lines, later } = await setup();
    await local.setAutomine(false);
    try {
      const { tx } = await sender.send([item(1)]);
      // Someone else with the key: a plain transfer on the same nonce, higher fee.
      const foreign = await account.signTransaction({
        type: 'eip1559',
        chainId: CHAIN_ID,
        nonce: tx?.nonce ?? 0,
        to: zeroAddress,
        value: 1n,
        gas: 21_000n,
        maxFeePerGas: parseGwei('500'),
        maxPriorityFeePerGas: parseGwei('100'),
      });
      await local.dropTransaction(tx?.txHash ?? '0x');
      await client.sendRawTransaction({ serializedTransaction: foreign });
      await local.mine(1);
      later(121);
      expect(await relayer.monitor()).toMatchObject({ failed: 1 });
      expect((await rows())[0]).toMatchObject({
        status: 'failed',
        lastError: 'nonce used by another transaction',
      });
      expect(lines.find((l) => l.msg === 'relayer nonce used elsewhere')?.level).toBe(50);
    } finally {
      await local.setAutomine(true);
    }
  });

  it('warns when the balance is under the alert threshold', async () => {
    const { relayer, lines } = await setup({
      balance: parseEther('0.01'),
      minBalance: parseEther('1'),
    });
    const result = await relayer.monitor();
    expect(result.balanceWei).toBe(parseEther('0.01'));
    expect(lines.find((l) => l.msg === 'relayer balance low')).toMatchObject({
      balanceWei: String(parseEther('0.01')),
    });
  });
});
