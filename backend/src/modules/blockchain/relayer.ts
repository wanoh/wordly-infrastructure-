import { and, asc, eq, gte, inArray, sql } from 'drizzle-orm';
import type { Logger } from 'pino';
import {
  keccak256,
  TransactionNotFoundError,
  TransactionReceiptNotFoundError,
  type Address,
  type Chain,
  type Hex,
  type LocalAccount,
  type PublicClient,
  type TransactionSerializable,
  type Transport,
} from 'viem';
import { chainTransactions, type CHAIN_TX_PURPOSES } from '../../db/schema/index.ts';
import type { Database } from '../../infra/db.ts';

export type RelayerPurpose = (typeof CHAIN_TX_PURPOSES)[number];
type TxRow = typeof chainTransactions.$inferSelect;
type Tx = Parameters<Parameters<Database['transaction']>[0]>[0];

/** Sending would take today's relayer spend past `RELAYER_DAILY_BUDGET_WEI` (Backend PRD §12). */
export class RelayerBudgetError extends Error {
  readonly spentWei: bigint;
  readonly neededWei: bigint;
  constructor(spentWei: bigint, neededWei: bigint) {
    super('relayer daily budget reached');
    this.name = 'RelayerBudgetError';
    this.spentWei = spentWei;
    this.neededWei = neededWei;
  }
}

export interface RelayerOptions {
  db: Database;
  client: PublicClient<Transport, Chain>;
  account: LocalAccount;
  chainId: number;
  /** Most wei the relayer may commit per UTC day: fees paid + fee caps still pending. */
  dailyBudgetWei: bigint;
  /** Warn ("relayer balance low") under this balance. */
  minBalanceWei: bigint;
  /** A mined tx is `confirmed` this many blocks deep (PAYMENT_CONFIRMATIONS). */
  confirmations: number;
  /** A broadcast unmined this long is re-checked and fee-bumped (PRD §13: 2 minutes). */
  txTimeoutSeconds: number;
  /** Fee increase per bump, percent (nodes need ≥ 10 to accept a replacement). */
  feeBumpPercent: number;
  /** Broadcasts per nonce before the monitor only rebroadcasts and alerts. */
  maxAttempts: number;
  /** Gas limit = estimate × (100 + this) / 100. */
  gasMarginPercent?: number;
  logger: Logger;
  now?: () => Date;
}

export interface SentTransaction {
  id: string;
  txHash: Hex;
  nonce: number;
  /** False when the broadcast failed: the monitor rebroadcasts it. */
  broadcast: boolean;
}

export interface MonitorResult {
  mined: number;
  confirmed: number;
  failed: number;
  bumped: number;
  rebroadcast: number;
  reorged: number;
  balanceWei: bigint;
}

const utcDayStart = (d: Date) =>
  new Date(Date.UTC(d.getUTCFullYear(), d.getUTCMonth(), d.getUTCDate()));

const errName = (err: unknown) => (err instanceof Error ? err.name : 'unknown');
/** Short, key-free error text for `last_error` (RPC messages never include our secrets). */
const errText = (err: unknown) =>
  (err instanceof Error
    ? ((err as { shortMessage?: string }).shortMessage ?? err.message)
    : 'error'
  ).slice(0, 300);

/**
 * What a day's broadcasts commit against the budget, per nonce: the fee actually paid
 * once one of its broadcasts landed, else the highest fee cap among its pending ones
 * (only one broadcast of a nonce can ever be mined).
 */
export function committedWei(
  rows: readonly Pick<TxRow, 'nonce' | 'status' | 'feeWei' | 'maxCostWei'>[],
): bigint {
  const paid = new Map<number, bigint>();
  const reserved = new Map<number, bigint>();
  for (const r of rows) {
    if (r.feeWei !== null) paid.set(r.nonce, r.feeWei);
    else if (r.status === 'pending' && r.maxCostWei > (reserved.get(r.nonce) ?? 0n)) {
      reserved.set(r.nonce, r.maxCostWei);
    }
  }
  let total = 0n;
  for (const v of paid.values()) total += v;
  for (const [nonce, v] of reserved) if (!paid.has(nonce)) total += v;
  return total;
}

/**
 * The backend relayer (Backend PRD §12–13): signs with its own account (KMS in staging
 * and production), assigns nonces, enforces the daily budget, records every broadcast in
 * `chain_transactions`, and monitors them (confirm, fee-bump, rebroadcast, alert).
 * Sends are serialised per relayer address with a transaction-scoped advisory lock, so
 * several API/worker nodes never hand out the same nonce.
 */
export class RelayerService {
  readonly #o: RelayerOptions;
  readonly #now: () => Date;

  constructor(options: RelayerOptions) {
    this.#o = options;
    this.#now = options.now ?? (() => new Date());
  }

  get address(): Address {
    return this.#o.account.address;
  }

  async #lock(tx: Tx): Promise<void> {
    const key = `relayer:${String(this.#o.chainId)}:${this.address.toLowerCase()}`;
    await tx.execute(sql`select pg_advisory_xact_lock(hashtextextended(${key}, 0))`);
  }

  async #committedToday(tx: Tx): Promise<bigint> {
    const rows = await tx
      .select({
        nonce: chainTransactions.nonce,
        status: chainTransactions.status,
        feeWei: chainTransactions.feeWei,
        maxCostWei: chainTransactions.maxCostWei,
      })
      .from(chainTransactions)
      .where(
        and(
          eq(chainTransactions.chainId, this.#o.chainId),
          eq(chainTransactions.fromAddress, this.address.toLowerCase()),
          gte(chainTransactions.createdAt, utcDayStart(this.#now())),
        ),
      );
    return committedWei(rows);
  }

  async #checkBudget(tx: Tx, extraWei: bigint): Promise<void> {
    const spent = await this.#committedToday(tx);
    if (spent + extraWei > this.#o.dailyBudgetWei) {
      this.#o.logger.warn(
        {
          relayer: this.address,
          spentWei: String(spent),
          neededWei: String(extraWei),
          budgetWei: String(this.#o.dailyBudgetWei),
        },
        'relayer budget reached',
      );
      throw new RelayerBudgetError(spent, extraWei);
    }
  }

  async #sign(fields: TransactionSerializable): Promise<Hex> {
    const serializer = this.#o.client.chain.serializers?.transaction;
    return this.#o.account.signTransaction(
      fields,
      serializer === undefined ? undefined : { serializer },
    );
  }

  async #broadcast(row: { id: string }, raw: Hex): Promise<boolean> {
    try {
      await this.#o.client.sendRawTransaction({ serializedTransaction: raw });
      return true;
    } catch (err) {
      // It may still have reached a node: the monitor checks before doing anything else.
      await this.#o.db
        .update(chainTransactions)
        .set({ lastError: errText(err), updatedAt: sql`now()` })
        .where(eq(chainTransactions.id, row.id));
      this.#o.logger.warn({ errName: errName(err), txId: row.id }, 'relayer broadcast failed');
      return false;
    }
  }

  /**
   * Estimates, checks the budget, takes the next nonce, signs, records (`pending`) and
   * broadcasts one transaction. Throws `RelayerBudgetError` (nothing recorded) or the
   * estimate's revert (nothing recorded: e.g. paused registry, missing role).
   */
  async send(input: {
    purpose: RelayerPurpose;
    to: Address;
    data: Hex;
    payload?: Readonly<Record<string, unknown>>;
  }): Promise<SentTransaction> {
    const { client, account, chainId } = this.#o;
    const estimate = await client.estimateGas({
      account: account.address,
      to: input.to,
      data: input.data,
    });
    const gas = (estimate * BigInt(100 + (this.#o.gasMarginPercent ?? 20))) / 100n;
    const fees = await client.estimateFeesPerGas({ type: 'eip1559' });
    const maxCost = gas * fees.maxFeePerGas;

    const { row, raw } = await this.#o.db.transaction(async (tx) => {
      await this.#lock(tx);
      await this.#checkBudget(tx, maxCost);
      const [local] = await tx
        .select({ max: sql<number | null>`max(${chainTransactions.nonce})` })
        .from(chainTransactions)
        .where(
          and(
            eq(chainTransactions.chainId, chainId),
            eq(chainTransactions.fromAddress, account.address.toLowerCase()),
            inArray(chainTransactions.status, ['pending', 'mined', 'confirmed', 'failed']),
          ),
        );
      const onChain = await client.getTransactionCount({
        address: account.address,
        blockTag: 'pending',
      });
      const nonce = Math.max(
        onChain,
        local?.max === null || local?.max === undefined ? 0 : local.max + 1,
      );
      const fields: TransactionSerializable = {
        type: 'eip1559',
        chainId,
        nonce,
        to: input.to,
        data: input.data,
        value: 0n,
        gas,
        maxFeePerGas: fees.maxFeePerGas,
        maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
      };
      const signed = await this.#sign(fields);
      const [inserted] = await tx
        .insert(chainTransactions)
        .values({
          chainId,
          purpose: input.purpose,
          fromAddress: account.address.toLowerCase(),
          toAddress: input.to.toLowerCase(),
          nonce,
          txHash: keccak256(signed),
          payload: { ...input.payload, raw: signed, data: input.data },
          gasLimit: gas,
          maxFeePerGas: fees.maxFeePerGas,
          maxPriorityFeePerGas: fees.maxPriorityFeePerGas,
          maxCostWei: maxCost,
        })
        .returning();
      if (inserted === undefined) throw new Error('chain transaction not recorded');
      return { row: inserted, raw: signed };
    });
    const broadcast = await this.#broadcast(row, raw);
    this.#o.logger.info(
      { txId: row.id, txHash: row.txHash, nonce: row.nonce, purpose: row.purpose, broadcast },
      'relayer tx sent',
    );
    return { id: row.id, txHash: row.txHash as Hex, nonce: row.nonce, broadcast };
  }

  async #receipt(hash: Hex) {
    try {
      return await this.#o.client.getTransactionReceipt({ hash });
    } catch (err) {
      if (err instanceof TransactionReceiptNotFoundError) return null;
      throw err;
    }
  }

  async #known(hash: Hex): Promise<boolean> {
    try {
      await this.#o.client.getTransaction({ hash });
      return true;
    } catch (err) {
      if (err instanceof TransactionNotFoundError) return false;
      throw err;
    }
  }

  /**
   * One monitoring pass (Backend PRD §13), run by the worker:
   * - `pending` → `mined`/`failed` from its receipt (with the fee paid); other broadcasts of
   *   that nonce → `replaced`.
   * - `mined` deep enough → `confirmed`; a `mined` tx whose receipt vanished (reorg) →
   *   `pending` again.
   * - The newest broadcast of a nonce pending longer than the timeout: rebroadcast if the
   *   node forgot it, else fee-bump (same nonce, +feeBumpPercent) within the budget; after
   *   `maxAttempts` only rebroadcast and alert. A nonce used by a transaction we never
   *   recorded is an incident (`relayer nonce used elsewhere`: see the runbook).
   * - Warns when the balance is under the alert threshold.
   */
  async monitor(): Promise<MonitorResult> {
    const { db, client, chainId, logger } = this.#o;
    const result: MonitorResult = {
      mined: 0,
      confirmed: 0,
      failed: 0,
      bumped: 0,
      rebroadcast: 0,
      reorged: 0,
      balanceWei: 0n,
    };
    const open = await db
      .select()
      .from(chainTransactions)
      .where(
        and(
          eq(chainTransactions.chainId, chainId),
          eq(chainTransactions.fromAddress, this.address.toLowerCase()),
          inArray(chainTransactions.status, ['pending', 'mined']),
        ),
      )
      .orderBy(asc(chainTransactions.nonce), asc(chainTransactions.attempts));
    const head = await client.getBlockNumber({ cacheTime: 0 });

    const byNonce = new Map<number, TxRow[]>();
    for (const r of open) byNonce.set(r.nonce, [...(byNonce.get(r.nonce) ?? []), r]);

    for (const [nonce, rows] of byNonce) {
      // Mined rows first: confirm, or put back to pending on a reorg.
      for (const r of rows.filter((x) => x.status === 'mined')) {
        const receipt = await this.#receipt(r.txHash as Hex);
        if (receipt === null) {
          await this.#update(r.id, { status: 'pending', feeWei: null, blockNumber: null });
          r.status = 'pending';
          result.reorged += 1;
          logger.warn({ txId: r.id, txHash: r.txHash }, 'relayer tx reorged out');
        } else if (head - receipt.blockNumber + 1n >= BigInt(this.#o.confirmations)) {
          await this.#update(r.id, { status: 'confirmed', blockNumber: receipt.blockNumber });
          result.confirmed += 1;
        }
      }
      if (rows.some((r) => r.status === 'mined')) continue;

      const pending = rows.filter((r) => r.status === 'pending');
      let landed: TxRow | undefined;
      for (const r of pending) {
        const receipt = await this.#receipt(r.txHash as Hex);
        if (receipt === null) continue;
        landed = r;
        const success = receipt.status === 'success';
        await this.#update(r.id, {
          status: success ? 'mined' : 'failed',
          feeWei: receipt.gasUsed * receipt.effectiveGasPrice,
          blockNumber: receipt.blockNumber,
          ...(success ? {} : { lastError: 'reverted' }),
        });
        if (success) result.mined += 1;
        else {
          result.failed += 1;
          logger.warn({ txId: r.id, txHash: r.txHash }, 'relayer tx reverted');
        }
        break;
      }
      if (landed !== undefined) {
        const losers = pending.filter((r) => r.id !== landed.id).map((r) => r.id);
        if (losers.length > 0) {
          await db
            .update(chainTransactions)
            .set({ status: 'replaced', updatedAt: sql`now()` })
            .where(inArray(chainTransactions.id, losers));
        }
        continue;
      }

      const newest = pending.at(-1);
      if (newest === undefined) continue;
      const ageMs = this.#now().getTime() - newest.createdAt.getTime();
      if (ageMs < this.#o.txTimeoutSeconds * 1000) continue;

      const latest = await client.getTransactionCount({
        address: this.address,
        blockTag: 'latest',
      });
      if (latest > nonce) {
        // The nonce is used, by no transaction of ours: someone else holds this key.
        await db
          .update(chainTransactions)
          .set({
            status: 'failed',
            lastError: 'nonce used by another transaction',
            updatedAt: sql`now()`,
          })
          .where(
            inArray(
              chainTransactions.id,
              pending.map((r) => r.id),
            ),
          );
        result.failed += pending.length;
        logger.error({ relayer: this.address, nonce }, 'relayer nonce used elsewhere');
        continue;
      }

      const raw = (newest.payload as { raw?: Hex }).raw;
      if (raw !== undefined && !(await this.#known(newest.txHash as Hex))) {
        if (await this.#broadcast(newest, raw)) result.rebroadcast += 1;
        await this.#update(newest.id, {});
        continue;
      }
      if (newest.attempts >= this.#o.maxAttempts) {
        logger.warn({ txId: newest.id, nonce, attempts: newest.attempts }, 'relayer tx stuck');
        continue;
      }
      if (await this.#bump(newest)) result.bumped += 1;
    }

    result.balanceWei = await client.getBalance({ address: this.address });
    if (result.balanceWei < this.#o.minBalanceWei) {
      logger.warn(
        {
          relayer: this.address,
          balanceWei: String(result.balanceWei),
          minBalanceWei: String(this.#o.minBalanceWei),
        },
        'relayer balance low',
      );
    }
    return result;
  }

  async #update(
    id: string,
    set: Partial<Pick<TxRow, 'status' | 'feeWei' | 'blockNumber' | 'lastError'>>,
  ): Promise<void> {
    await this.#o.db
      .update(chainTransactions)
      .set({ ...set, updatedAt: sql`now()` })
      .where(eq(chainTransactions.id, id));
  }

  /** Same nonce and call, fees raised by `feeBumpPercent` (or today's estimate if higher). */
  async #bump(prev: TxRow): Promise<boolean> {
    const { client, chainId } = this.#o;
    const pct = BigInt(100 + this.#o.feeBumpPercent);
    const estimate = await client.estimateFeesPerGas({ type: 'eip1559' });
    const bump = (old: bigint, now: bigint) => {
      const raised = (old * pct + 99n) / 100n;
      return raised > now ? raised : now;
    };
    const maxFeePerGas = bump(prev.maxFeePerGas, estimate.maxFeePerGas);
    const maxPriorityFeePerGas = bump(prev.maxPriorityFeePerGas, estimate.maxPriorityFeePerGas);
    const maxCost = prev.gasLimit * maxFeePerGas;
    const data = (prev.payload as { data?: Hex }).data;
    if (data === undefined) return false;
    let next: { row: TxRow; raw: Hex };
    try {
      next = await this.#o.db.transaction(async (tx) => {
        await this.#lock(tx);
        // Only the increase over this nonce's current cap is new spend.
        await this.#checkBudget(tx, maxCost - prev.maxCostWei);
        const signed = await this.#sign({
          type: 'eip1559',
          chainId,
          nonce: prev.nonce,
          to: prev.toAddress as Address,
          data,
          value: 0n,
          gas: prev.gasLimit,
          maxFeePerGas,
          maxPriorityFeePerGas,
        });
        const [row] = await tx
          .insert(chainTransactions)
          .values({
            chainId: prev.chainId,
            purpose: prev.purpose,
            fromAddress: prev.fromAddress,
            toAddress: prev.toAddress,
            nonce: prev.nonce,
            gasLimit: prev.gasLimit,
            txHash: keccak256(signed),
            status: 'pending',
            payload: { ...(prev.payload as object), raw: signed },
            maxFeePerGas,
            maxPriorityFeePerGas,
            maxCostWei: maxCost,
            feeWei: null,
            blockNumber: null,
            attempts: prev.attempts + 1,
            lastError: null,
          })
          .returning();
        if (row === undefined) throw new Error('chain transaction not recorded');
        return { row, raw: signed };
      });
    } catch (err) {
      if (err instanceof RelayerBudgetError) return false;
      throw err;
    }
    await this.#broadcast(next.row, next.raw);
    this.#o.logger.info(
      { txId: next.row.id, nonce: prev.nonce, attempts: next.row.attempts },
      'relayer tx fee bumped',
    );
    return true;
  }
}
